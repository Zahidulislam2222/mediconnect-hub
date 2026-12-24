import { errorName } from "@/lib/error-name";
import privacyNotices from '@/content/privacy-notices.json';
import { useState, useEffect, useRef } from "react";
import { useNavigate, useLocation, useSearchParams } from "react-router-dom";
import { getCurrentUser } from 'aws-amplify/auth'; // Updated import
import {
  ConsoleLogger,
  DefaultDeviceController,
  DefaultMeetingSession,
  LogLevel,
  MeetingSessionConfiguration
} from "amazon-chime-sdk-js";
import {
  MessageSquare,
  Mic,
  MicOff,
  Video,
  VideoOff,
  PhoneOff,
  Sparkles,
  ChevronRight,
  Users,
  ShieldCheck,
  Loader2
} from "lucide-react";
import { CallChat } from "@/components/consultation/CallChat";
import { ScribeNote } from "@/components/consultation/ScribeNote";
import { Button } from "@/components/ui/button";
import { useVerifiedSession } from "@/context/VerifiedSession";
import { controlLabels } from "@/lib/control-labels";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import copy from "@/content/consultation.json";
import callChat from "@/config/call-chat.json";
import chatCopy from "@/content/call-chat.json";
import { useMinWidth } from "@/hooks/use-min-width";
import { api, rejectionReason } from "@/lib/api";
import { getUser, clearAllSensitive } from "@/lib/secure-storage";
import { publicEnv } from "@/config/env";

export default function ConsultationRoom() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { toast } = useToast();
  // The visit note is a doctor's document; the service refuses it to anyone else.
  const isDoctor = useVerifiedSession()?.role === 'doctor';

  // --- 1. DATA FROM NAVIGATION ---
  const appointmentId = location.state?.appointmentId || searchParams.get("appointmentId");

  // --- 2. STATE ---
  const [hasJoined, setHasJoined] = useState(false);
  const [isJoining, setIsJoining] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoOff, setIsVideoOff] = useState(false);
  const [isRemoteVideoActive, setIsRemoteVideoActive] = useState(false); // New: Tracks if remote video is actually flowing
  const [activeTab, setActiveTab] = useState(isDoctor ? "scribe" : "chat");
  // Beside the video on a wide window; on a phone or tablet a button opens it over the video.
  const wide = useMinWidth(callChat.sidePanelMinWidth);
  const [panelOpen, setPanelOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const chatVisible = activeTab === "chat" && (wide || panelOpen);
  useEffect(() => { if (chatVisible) setUnread(0); }, [chatVisible]);
  const [roster, setRoster] = useState<Record<string, boolean>>({});
  const [localUserId, setLocalUserId] = useState<string>("");
  const [transcriptLines, setTranscriptLines] = useState<{ sender: string, text: string }[]>([]);
  const fullTranscriptRef = useRef<string>(""); // Used for the final summary

  // --- 3. REFS ---
  const meetingSessionRef = useRef<DefaultMeetingSession | null>(null);
  const audioVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const hiddenAudioRef = useRef<HTMLAudioElement>(null);
  const remoteTile = useRef<number | null>(null);
  const camera = useRef<string | null>(null);

  // --- 5. TOGGLE HANDLERS ---
  const toggleMute = () => {
    if (meetingSessionRef.current) {
      const muted = !isMuted;
      if (muted) meetingSessionRef.current.audioVideo.realtimeMuteLocalAudio();
      else meetingSessionRef.current.audioVideo.realtimeUnmuteLocalAudio();
      setIsMuted(muted);
    }
  };

  const toggleVideo = async () => {
    const audioVideo = meetingSessionRef.current?.audioVideo;
    if (!audioVideo) return;
    if (!isVideoOff) {
      // The picture stops at once; without the second step the camera, and its light, would stay on.
      setIsVideoOff(true);
      audioVideo.stopLocalVideoTile();
      await audioVideo.stopVideoInput().catch(() => undefined);
      return;
    }
    try {
      camera.current ??= (await audioVideo.listVideoInputDevices())[0]?.deviceId ?? null;
      if (!camera.current) throw new Error("NO_CAMERA");
      await audioVideo.startVideoInput(camera.current);
      // The person may have left while the camera was starting.
      if (meetingSessionRef.current?.audioVideo !== audioVideo) { await audioVideo.stopVideoInput(); return; }
      audioVideo.startLocalVideoTile();
      setIsVideoOff(false);
    } catch {
      camera.current = null; // Another camera may be connected by the next attempt.
      toast({ variant: "destructive", title: copy.cameraFailedTitle, description: copy.cameraFailedDescription });
    }
  };

  /** Ends the call in this browser: the meeting, and the camera and microphone, whose light would stay on otherwise. */
  const endCall = ({ audioVideo }: DefaultMeetingSession) => {
    audioVideo.stopLocalVideoTile();
    audioVideo.stop();
    void Promise.allSettled([audioVideo.stopVideoInput(), audioVideo.stopAudioInput()]);
  };
  const leaveMeeting = () => {
    const session = meetingSessionRef.current;
    meetingSessionRef.current = null;
    if (session) endCall(session);
  };
  // Any way out of this page ends the call: the browser's back button, a menu link or a sign-out.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => { left.current = true; leaveMeeting(); };
  }, []);

  const handleExit = () => {
    // First of all, nobody is seen or heard any more. The service may take long to answer, and leaving does not wait for it.
    leaveMeeting();
    // Only the doctor closes the visit; the service refuses it to a patient, who just leaves.
    if (isDoctor) void (async () => {
      try { await api.delete(`/video/session?appointmentId=${appointmentId}`); }
      catch { toast({ variant: "destructive", title: copy.visitNotEndedTitle, description: copy.visitNotEndedDescription, duration: Infinity }); }
    })();

    // 3. Navigate immediately (Prevent lobby flash)
    // ─── SECURE STORAGE FIX ───
    // ORIGINAL: const currentUser = JSON.parse(localStorage.getItem('user') || '{}');
    const currentUser = getUser() || {};
    navigate(currentUser.role === 'doctor' ? '/patient-queue' : '/appointments');
  };

  // --- HELPER FOR SPEAKERS ---
  const getBestAudioOutput = async (meetingSession: DefaultMeetingSession) => {
    const audioOutputs = await meetingSession.audioVideo.listAudioOutputDevices();
    const defaultDevice = audioOutputs.find(d => d.deviceId === 'default');
    return defaultDevice?.deviceId || audioOutputs[0]?.deviceId || null;
  };

  // --- 6. JOIN LOGIC ---
  const handleJoin = async () => {
    if (!appointmentId) {
      toast({ variant: "destructive", title: "Error", description: "Missing Appointment ID." });
      return;
    }

    setIsJoining(true);
    try {
      // A. Authentication & User Identity
      const currentUser = await getCurrentUser();
      setLocalUserId(currentUser.userId); // Store for Chat logic

      // B. Backend Session Request
      const data: any = await api.post('/video/session', { appointmentId });
      const { Meeting, Attendee } = data;

      // C. Initialize SDK
      const logger = new ConsoleLogger('MediConnectLogger', LogLevel.WARN); // WARN level for Production
      const deviceController = new DefaultDeviceController(logger);
      const configuration = new MeetingSessionConfiguration(Meeting, Attendee);
      const meetingSession = new DefaultMeetingSession(configuration, logger, deviceController);
      // The person may leave the page while the devices are still starting.
      const gone = () => { if (left.current) endCall(meetingSession); return left.current; };
      if (gone()) return;
      meetingSessionRef.current = meetingSession;

      // D. Audio Input Selection
      const audioInputs = await meetingSession.audioVideo.listAudioInputDevices();
      let bestMic = audioInputs.find(d => d.deviceId === 'default') ||
        audioInputs.find(d => d.label.toLowerCase().includes("realtek")) ||
        audioInputs[0];

      if (bestMic) {
        await meetingSession.audioVideo.startAudioInput(bestMic.deviceId);
        if (gone()) return;
      }

      // E. Video Input Selection
      const videoInputs = await meetingSession.audioVideo.listVideoInputDevices();
      if (videoInputs.length > 0) {
        camera.current = videoInputs[0].deviceId;
        await meetingSession.audioVideo.startVideoInput(videoInputs[0].deviceId);
        if (gone()) return;
      }

      // F. Audio Output Selection
      const bestSpeakerId = await getBestAudioOutput(meetingSession);
      if (bestSpeakerId) {
        await meetingSession.audioVideo.chooseAudioOutput(bestSpeakerId);
      }

      // G. Observers (The "Eyes & Ears")
      meetingSession.audioVideo.addObserver({
        // VIDEO BINDING
        videoTileDidUpdate: (tileState: any) => {
          if (!tileState.boundAttendeeId || tileState.isContent) return;

          if (tileState.localTile) {
            // Bind Local Video
            if (audioVideoRef.current) {
              meetingSession.audioVideo.bindVideoElement(tileState.tileId, audioVideoRef.current);
            }
          } else {
            // Bind Remote Video
            if (remoteVideoRef.current) {
              meetingSession.audioVideo.bindVideoElement(tileState.tileId, remoteVideoRef.current);
              remoteTile.current = tileState.tileId;
              setIsRemoteVideoActive(true); // <--- UPDATE UI STATE
            }
          }
        },
        // REMOTE VIDEO STOPPED
        videoTileWasRemoved: (tileId: number) => {
          // The tile is already gone here, so it cannot be asked whose it was.
          if (tileId !== remoteTile.current) return;
          remoteTile.current = null;
          setIsRemoteVideoActive(false);
        },
        // AUDIO START
        audioVideoDidStart: async () => {
          const audioOutputElement = hiddenAudioRef.current;
          if (audioOutputElement) {
            await meetingSession.audioVideo.bindAudioElement(audioOutputElement);
            audioOutputElement.volume = 1.0;

            // BROWSER COMPATIBILITY FIX: Check if setSinkId exists (Fixes Safari/Firefox crash)
            if ('setSinkId' in audioOutputElement && bestSpeakerId) {
              // @ts-ignore - Typescript might not know about setSinkId yet
              await audioOutputElement.setSinkId(bestSpeakerId);
            }

            try {
              await audioOutputElement.play();
            } catch (err) {
              console.warn("Autoplay blocked - User interaction needed");
            }
          }
        },
      });

      // Presence Subscription
      meetingSession.audioVideo.realtimeSubscribeToAttendeeIdPresence(
        (attendeeId: string, present: boolean) => {
          setRoster((prev) => {
            const newRoster = { ...prev };
            if (present) newRoster[attendeeId] = true;
            else delete newRoster[attendeeId];
            return newRoster;
          });
        }
      );

      // H. Start Session
      if (gone()) return;
      meetingSession.audioVideo.start();
      meetingSession.audioVideo.startLocalVideoTile();
      setHasJoined(true);
      toast({ title: "Secure Connection Established", description: privacyNotices.sessionConnected });

      // 🟢 ADD THIS: Listen for Live Transcription
      // 🟢 UPDATED WITH TYPE CAST TO FIX TS2339
      // 🟢 FIX: Correct Transcription Listener for Chime SDK JS
      meetingSession.audioVideo.transcriptionController.subscribeToTranscriptEvent((transcriptEvent: any) => {
          const results = transcriptEvent.results;
          if (!results) return;

          results.forEach((result: any) => {
            if (!result.alternatives || !result.alternatives[0]) return;
            
            const { transcript } = result.alternatives[0];
            const attendeeId = result.resultId; // Or check result.alternatives[0].items[0].attendeeId if available
            const isFinal = !result.isPartial;

            if (isFinal && transcript) {
              const sender = attendeeId === localUserId ? "Doctor" : "Patient";
              
              // Update State
              setTranscriptLines(prev => [...prev, { sender, text: transcript }]);
              
              // Update Ref for summary
              fullTranscriptRef.current += `${sender}: ${transcript}\n`;
            }
          });
      });

    } catch (error: any) {
      // The microphone may already be on, for example when the camera is blocked.
      leaveMeeting();
      console.error("Join Error:", errorName(error));
      const msg = error?.message || String(error);
      
      // 🟢 ADDED AUTH RULE
      if (msg.includes('401') || msg.includes('The user is not authenticated')) {
        // ─── SECURE STORAGE FIX ───
        // ORIGINAL: localStorage.clear();
        clearAllSensitive();
        navigate("/auth");
        return;
      }

      toast({ variant: "destructive", title: "Connection Failed", description: rejectionReason(error) ?? "Could not establish secure link." });
    } finally {
      setIsJoining(false);
    }
    

  };

  // --- LOBBY SCREEN ---
  if (!hasJoined) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-4">
        {/* HIDDEN AUDIO ELEMENT FOR CHIME */}
        <audio ref={hiddenAudioRef} style={{ display: 'none' }} />

        <div className="w-full max-w-4xl grid grid-cols-1 md:grid-cols-2 gap-8 items-center">
          <div className="space-y-4">
            <div className="relative aspect-video bg-slate-900 rounded-2xl overflow-hidden border border-slate-800 shadow-2xl flex items-center justify-center">
              <Video className="h-16 w-16 text-slate-700 animate-pulse" />
              <p className="absolute bottom-4 text-xs text-slate-300">{copy.previewNote}</p>
            </div>
          </div>

          <div className="space-y-6 text-center md:text-left">
            <div>
              <h1 className="text-3xl font-bold mb-2">{appointmentId ? copy.title : copy.noAppointmentTitle}</h1>
              {!appointmentId && <p className="text-slate-300">{copy.noAppointmentDescription}</p>}
            </div>

            <div className="flex flex-col gap-3">
              {appointmentId ? <Button
                size="lg"
                className="w-full h-14 text-lg bg-emerald-700 text-white hover:bg-emerald-800 shadow-lg shadow-emerald-900/20"
                onClick={handleJoin}
                disabled={isJoining}
              >
                {isJoining ? <Loader2 aria-hidden="true" className="mr-2 h-5 w-5 animate-spin" /> : <ShieldCheck aria-hidden="true" className="mr-2 h-5 w-5" />}
                {isJoining ? "Establishing Secure Link..." : "Join Consultation"}
              </Button> : <Button size="lg" className="w-full h-14 text-lg bg-emerald-700 text-white hover:bg-emerald-800"
                onClick={() => navigate(getUser()?.role === 'doctor' ? '/patient-queue' : '/appointments')}>{copy.chooseAppointment}</Button>}
              <Button variant="outline" className="w-full bg-slate-800 text-white border-slate-700 hover:bg-slate-700" onClick={() => navigate(-1)}>
                {copy.cancel}
              </Button>
            </div>
            {appointmentId && <p className="text-xs text-slate-300 text-center md:text-left">{copy.consent}</p>}
          </div>
        </div>
      </div>
    );
  }

  // --- MAIN ROOM ---
  return (
    <div className="min-h-screen bg-slate-950 text-white overflow-hidden">
      <audio ref={hiddenAudioRef} style={{ display: 'none' }} />

      {/* Header */}
      <header className="h-16 flex items-center justify-between px-6 border-b border-white/10 bg-slate-900/50 backdrop-blur-sm fixed top-0 left-0 right-0 z-50">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="icon" aria-label={controlLabels.back} onClick={() => navigate(-1)}>
            <ChevronRight className="h-5 w-5 rotate-180" />
          </Button>
          <div>
            <h1 className="font-semibold text-sm md:text-base">Consultation Room</h1>
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <p className="text-xs text-emerald-400/80">{privacyNotices.securityStatus}</p>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="border-white/10 bg-white/5 hidden md:flex">
            <Users className="w-3 h-3 mr-1" /> {Object.keys(roster).length} Active
          </Badge>
        </div>
      </header>

      {/* Main Content */}
      <div className="pt-16 flex h-screen">

        {/* Video Grid */}
        <div className="flex-1 p-4 flex flex-col gap-4 relative">

          {/* REMOTE VIDEO (Doctor/Patient) */}
          <div className="flex-1 rounded-2xl bg-slate-800 relative overflow-hidden flex items-center justify-center border border-white/10 shadow-2xl">
            <video
              ref={remoteVideoRef}
              className="w-full h-full object-cover"
              // Correct Logic: Only show video element if we have active remote video
              style={{ display: isRemoteVideoActive ? 'block' : 'none' }}
              autoPlay
              playsInline
            />

            {/* Fallback Avatar when no remote video */}
            {!isRemoteVideoActive && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-900">
                <div className="text-center animate-in fade-in zoom-in duration-500">
                  <Avatar className="h-32 w-32 mx-auto mb-4 border-4 border-emerald-500/20">
                    <AvatarFallback className="bg-slate-800 text-3xl font-bold text-emerald-500">
                      {Object.keys(roster).length > 1 ? "VIDEO OFF" : "WAITING"}
                    </AvatarFallback>
                  </Avatar>
                  <h2 className="text-xl font-medium text-slate-300">
                    {Object.keys(roster).length > 1 ? "Participant camera is off" : "Waiting for participant to join..."}
                  </h2>
                </div>
              </div>
            )}
          </div>

          {/* LOCAL VIDEO (PiP) */}
          <div className="absolute bottom-24 right-8 w-48 md:w-64 aspect-video bg-black rounded-xl overflow-hidden border-2 border-slate-700 shadow-2xl hover:scale-105 transition-transform cursor-pointer z-20">
            {/* Kept in the page while the camera is off: the call shows the picture in this element when it is switched on again. */}
            <video ref={audioVideoRef} hidden={isVideoOff} className={cn("w-full h-full object-cover transform -scale-x-100", isVideoOff && "hidden")} muted autoPlay playsInline />
            {isVideoOff && (
              <div className="w-full h-full flex items-center justify-center bg-slate-900 text-slate-300 text-xs flex-col gap-2">
                <VideoOff aria-hidden="true" className="h-6 w-6 opacity-50" />
                <span>{copy.cameraOff}</span>
              </div>
            )}
            <div className="absolute bottom-2 left-2 text-[10px] font-medium bg-black/60 px-2 py-0.5 rounded backdrop-blur-md">
              You
            </div>
          </div>

          {/* Bottom Controls */}
          <div className="h-20 flex items-center justify-center gap-4">
            <Button
              variant="secondary"
              size="icon"
              className={cn("h-14 w-14 rounded-full shadow-lg transition-all", isMuted ? "bg-red-500 text-white hover:bg-red-600" : "bg-slate-800 text-white hover:bg-slate-700")}
              aria-label={isMuted ? controlLabels.unmute : controlLabels.mute}
              onClick={toggleMute}
            >
              {isMuted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
            </Button>
            <Button
              variant="secondary"
              size="icon"
              className={cn("h-14 w-14 rounded-full shadow-lg transition-all", isVideoOff ? "bg-red-500 text-white hover:bg-red-600" : "bg-slate-800 text-white hover:bg-slate-700")}
              aria-label={isVideoOff ? controlLabels.cameraOn : controlLabels.cameraOff}
              onClick={toggleVideo}
            >
              {isVideoOff ? <VideoOff className="h-6 w-6" /> : <Video className="h-6 w-6" />}
            </Button>
            <Button
              variant="destructive"
              size="icon"
              className="h-14 w-14 rounded-full shadow-lg bg-red-600 hover:bg-red-800"
              aria-label={controlLabels.leaveCall}
              onClick={handleExit}
            >
              <PhoneOff className="h-6 w-6" />
            </Button>
            {!wide && (
              <Button variant="secondary" size="icon" className="relative h-14 w-14 rounded-full shadow-lg bg-slate-800 text-white hover:bg-slate-700"
                aria-label={panelOpen ? chatCopy.closePanel : chatCopy.openPanel} aria-expanded={panelOpen} aria-controls="call-side-panel" onClick={() => { if (!panelOpen && unread) setActiveTab("chat"); setPanelOpen(!panelOpen); }}>
                <MessageSquare className="h-6 w-6" />
                {unread > 0 && <span className="absolute -top-1 -right-1 rounded-full bg-emerald-700 px-2 py-0.5 text-xs">{unread}</span>}
              </Button>
            )}
            <span role="status" className="sr-only">{unread > 0 ? chatCopy.arrived : ""}</span>
          </div>
        </div>

        {/* Right Sidebar */}
        <div id="call-side-panel" className={cn("border-l border-white/10 bg-slate-900 flex-col min-h-0", wide ? "flex w-96" : panelOpen ? "flex absolute inset-x-0 top-16 bottom-28 z-30" : "hidden")}>
          <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 min-h-0 flex flex-col">
            <div className="p-4 border-b border-white/10">
              <TabsList className={cn("w-full grid bg-slate-800", isDoctor ? "grid-cols-2" : "grid-cols-1")}>
                {isDoctor && <TabsTrigger value="scribe">AI Scribe</TabsTrigger>}
                <TabsTrigger value="chat">{chatCopy.tab}{unread > 0 && ` (${chatCopy.unread.replace("{count}", String(unread))})`}</TabsTrigger>
              </TabsList>
            </div>

            {/* Kept while the chat is open: a note that was not saved exists only here. */}
            {isDoctor && <TabsContent value="scribe" forceMount hidden={activeTab !== "scribe"} className="flex-1 min-h-0 p-0 m-0 overflow-hidden">
              <ScrollArea className="h-full p-4">
                <div className="space-y-6">
                  <Card className="bg-slate-800/50 border-white/5 p-4">
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2 text-emerald-400 text-sm font-medium">
                        <Sparkles className="w-4 h-4" /> Live AI Scribe
                      </div>
                    </div>
                    {transcriptLines.length > 0 && <ScribeNote appointmentId={appointmentId} patientId={location.state?.patientId}
                      transcript={() => fullTranscriptRef.current} onSignedOut={() => { clearAllSensitive(); navigate("/auth"); }} />}
                    <div className="space-y-3 max-h-[400px] overflow-y-auto pr-2 custom-scrollbar">
                      {transcriptLines.length === 0 ? (
                        <p className="text-slate-500 italic text-xs text-center py-10">
                          AI is listening... speak to begin transcription.
                        </p>
                      ) : (
                        transcriptLines.map((line, i) => (
                          <div key={i} className="text-xs border-l-2 border-emerald-500/30 pl-3 py-1">
                            <span className="font-bold text-emerald-400 block mb-0.5">{line.sender}</span>
                            <p className="text-slate-300 leading-relaxed">{line.text}</p>
                          </div>
                        ))
                      )}
                    </div>
                  </Card>
                </div>
              </ScrollArea>
            </TabsContent>}

            {/* Kept while the other tab is open: an unsent line exists only here, and new lines must be noticed. */}
            <TabsContent value="chat" forceMount hidden={activeTab !== "chat"} className={cn("flex-1 min-h-0 p-0 m-0 flex-col", activeTab === "chat" && "flex")}>
              <CallChat key={`${appointmentId} ${localUserId}`} appointmentId={appointmentId} userId={localUserId} isDoctor={isDoctor} visible={chatVisible}
                onArrival={count => { if (!chatVisible) setUnread(known => known + count); }} />
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  );
}
