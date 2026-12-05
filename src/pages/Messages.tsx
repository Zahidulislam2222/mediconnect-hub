import { authorizedSocketUrl } from '@/lib/socket-ticket';
import { useState, useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { getCurrentUser } from 'aws-amplify/auth';
import {
    Send, Search, Video,
    Loader2, User, Paperclip, CheckCheck, ChevronLeft, Lock
} from "lucide-react";

import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import { buildChatMessagePayload, chatMessageText, CHAT_MESSAGE_MAX_LENGTH } from "@/lib/chat-contract";
import { messagesContent } from "@/lib/messages-content";
import { getUser, setUser, clearAllSensitive } from "@/lib/secure-storage";
import { useToast } from "@/hooks/use-toast";
import { publicEnv } from "@/config/env";

// Interface for our Clean Contact List
interface Contact {
    id: string;          // The Person's ID (PatientID or DoctorID)
    name: string;        // Name
    avatar: string;      // URL
    role: string;        // "Doctor" or "Patient"
    lastSeen?: string;
    specialization?: string; // For doctors
}

interface Message {
    senderId: string;
    text: string;
    timestamp: string;
    conversationId?: string;
    resource?: any; // FHIR structure
    isOptimistic?: boolean; 
}

export default function Messages() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const { toast } = useToast();
    const messagesEndRef = useRef<HTMLDivElement>(null);
    
    // --- STATE ---
    const [currentUser, setCurrentUser] = useState<any>(null);
    const [userRole, setUserRole] = useState<'patient' | 'doctor'>('patient');
    
    const [contacts, setContacts] = useState<Contact[]>([]);
    const [loadingContacts, setLoadingContacts] = useState(true);

    const [selectedRecipientId, setSelectedRecipientId] = useState<string | null>(null);
    const [activeContact, setActiveContact] = useState<Contact | null>(null);
    
    const [messages, setMessages] = useState<Message[]>([]);
    const [loadingMessages, setLoadingMessages] = useState(false);
    const [inputMessage, setInputMessage] = useState("");
    // The open conversation and the draft, read by a send that finishes after the user switched contact or typed
    // again (T7-22 reviews 1-2). Updated together with their state, never during render.
    const selectedRecipientRef = useRef<string | null>(null);
    const draftRef = useRef("");
    const updateDraft = (value: string) => { draftRef.current = value; setInputMessage(value); };

    /** Opens a conversation. The draft and the previous history are cleared so nothing typed or shown for one
     * contact can be sent to, or seen under, another. */
    const selectConversation = (recipientId: string | null) => {
        if (recipientId === selectedRecipientRef.current) return;
        selectedRecipientRef.current = recipientId;
        updateDraft("");
        setMessages([]);
        setSelectedRecipientId(recipientId);
    };

    // --- 1. INITIALIZATION & DEDUPLICATION ---
    useEffect(() => {
        const init = async () => {
            try {
                const authUser = await getCurrentUser();
                const storedUser = getUser() || {};
                const currentRole = storedUser.role || 'patient';
                const isDoctor = currentRole === 'doctor';

                setCurrentUser({ ...storedUser, id: authUser.userId });
                setUserRole(currentRole);

                // 1. Fetch Appointments to build contact list
                const paramKey = isDoctor ? 'doctorId' : 'patientId';
                const res: any = await api.get(`/appointments?${paramKey}=${authUser.userId}`);
                const rawList = res.existingBookings || (Array.isArray(res) ? res : []);
                
                const uniqueMap = new Map<string, Contact>();

                // 2. Identify Unique People from Appointments
                rawList.forEach((item: any) => {
                    const contactId = isDoctor ? item.patientId : item.doctorId;
                    const contactName = isDoctor ? item.patientName : item.doctorName;

                    if (!contactId) return;

                    if (!uniqueMap.has(contactId)) {
                        uniqueMap.set(contactId, {
                            id: contactId,
                            name: contactName || "Unknown",
                            avatar: "", // Will be filled in next step
                            role: isDoctor ? "Patient" : "Doctor",
                            specialization: isDoctor ? "Patient" : (item.specialization || "General Practice")
                        });
                    }
                });

                // 3. 🟢 FIX: Fetch Profiles using correct REST endpoints (Matches Appointments.tsx logic)
                const uniqueContactIds = Array.from(uniqueMap.keys());
                const profiles = await Promise.all(
                    uniqueContactIds.map(id => {
                        // Use standard GET endpoints, NOT /register-...
                        const endpoint = isDoctor ? `/patients/${id}` : `/doctors/${id}`;
                        return api.get(endpoint).catch(() => null);
                    })
                );

                // 4. Hydrate Map with real Avatars
                profiles.forEach((p: any) => {
                    if (p) {
                        const profileData = p.Item || p; // Handle DynamoDB wrapper if present
                        const pid = profileData.patientId || profileData.doctorId || profileData.id;
                        
                        if (uniqueMap.has(pid)) {
                            const contact = uniqueMap.get(pid)!;
                            contact.avatar = profileData.avatar || ""; 
                            if (profileData.specialization) contact.specialization = profileData.specialization;
                            uniqueMap.set(pid, contact);
                        }
                    }
                });

                // 5. Update State
                setContacts(Array.from(uniqueMap.values()));

                // 6. Handle URL Redirect (e.g. clicking "Message" from Appointment Card)
                const targetAptId = searchParams.get("appointmentId");
                if (targetAptId && rawList.length > 0) {
                    const targetApt = rawList.find((a: any) => a.appointmentId === targetAptId);
                    if (targetApt) {
                        const personId = isDoctor ? targetApt.patientId : targetApt.doctorId;
                        if (personId) selectConversation(personId);
                    }
                }
            } catch (error: any) {
                console.error("Init Error:", error);
                const msg = error?.message || String(error);

                if (
                    msg.includes('401') || 
                    msg.includes('403') || 
                    msg.includes('The user is not authenticated') 
                ) {
                    clearAllSensitive();
                    navigate("/auth");
                }
            } finally {
                setLoadingContacts(false);
            }
        };
        init();
    }, []);

    // --- 🟢 REAL-TIME WEBSOCKET LISTENER ---
    useEffect(() => {
        // 1. Safety Guard
        if (!currentUser || !selectedRecipientId) return;

        let socket: WebSocket | null = null;
        let cancelled = false;

        const connectWebSocket = async () => {
            const url = await authorizedSocketUrl();
            if (cancelled) return;
            socket = new WebSocket(url);

            socket.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data);

                    // 🟢 HIPAA Logic: Only display if the message belongs to current view
                    if (data.type === "message" && data.senderId === selectedRecipientId) {
                        setMessages(prev => {
                            // Dedup based on timestamp + text
                            const isDuplicate = prev.some(m => m.timestamp === data.timestamp && m.text === data.text);
                            if (isDuplicate) return prev;
                            return [...prev, data];
                        });
                    }
                } catch {
                    // Message parsing failed
                }
            };
        };

        connectWebSocket().catch(() => console.error("Secure chat connection unavailable"));

        return () => {
            cancelled = true;
            if (socket && socket.readyState === WebSocket.OPEN) {
                socket.close();
            }
        };
    }, [currentUser, selectedRecipientId]);

    // --- 2. UPDATE ACTIVE CONTACT METADATA ---
    useEffect(() => {
        if (selectedRecipientId && contacts.length > 0) {
            const match = contacts.find(c => c.id === selectedRecipientId);
            if (match) setActiveContact(match);
        }
    }, [selectedRecipientId, contacts]);

    // --- 3. LOAD HISTORY ---
    useEffect(() => {
        if (!selectedRecipientId) return;

        // A slower answer for the previous contact must not replace this conversation's history.
        let current = true;
        const loadHistory = async () => {
            setLoadingMessages(true);
            try {
                const history: any = await api.get(`/chat/history?recipientId=${selectedRecipientId}`);
                if (current) setMessages(history);
            } catch (error) {
                console.error("History Error", error);
            } finally {
                if (current) setLoadingMessages(false);
            }
        };
        loadHistory();
        return () => { current = false; };
    }, [selectedRecipientId]);

    // --- 4. AUTO SCROLL ---
    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages]);

    // --- 5. SEND MESSAGE ---
    const handleSendMessage = async () => {
        if (!currentUser) return;
        const payload = buildChatMessagePayload(selectedRecipientId, inputMessage);
        if (!payload) return;

        // Optimistic UI update; rolled back if the send fails so no message is shown as sent when it was not.
        const tempMsg: Message = {
            senderId: currentUser.id,
            text: payload.content,
            timestamp: new Date().toISOString(),
            isOptimistic: true
        };
        setMessages(prev => [...prev, tempMsg]);
        updateDraft("");

        try {
            await api.post('/chat/ws-event', payload);
        } catch (error) {
            console.error("Send Error:", error);
            setMessages(prev => prev.filter(message => message !== tempMsg));
            if (selectedRecipientRef.current === payload.recipientId && !draftRef.current.trim()) {
                // Still the same conversation and nothing new typed: put the text back so it can be sent again.
                updateDraft(payload.content);
                toast({ variant: "destructive", title: messagesContent.sendFailedTitle, description: messagesContent.sendFailedDescription });
            } else if (selectedRecipientRef.current === payload.recipientId) {
                // New text was typed while sending: keep it and say the failed message was not put back.
                toast({ variant: "destructive", title: messagesContent.sendFailedTitle, description: messagesContent.sendFailedKeptDraft });
            } else {
                // Another conversation is open: never put this text in its message box, where it could go to the wrong person.
                const name = contacts.find(contact => contact.id === payload.recipientId)?.name || messagesContent.unknownContact;
                toast({ variant: "destructive", title: messagesContent.sendFailedTitle,
                    description: messagesContent.sendFailedOtherContact.replace('{name}', name) });
            }
        }
    };

    return (
        <DashboardLayout
            title="Secure Messages"
            subtitle="Encrypted clinical communication"
            userRole={userRole}
            userName={currentUser?.name}
            userAvatar={currentUser?.avatar}
            onLogout={async () => navigate("/")}
        >
            <div className="h-[calc(100vh-12rem)] min-h-[600px] flex rounded-xl overflow-hidden border border-border/50 bg-card shadow-sm animate-fade-in">
                
                {/* LEFT: CONTACT LIST */}
                <div className={cn(
                    "w-full md:w-80 border-r border-border/50 bg-slate-50/50 flex flex-col",
                    selectedRecipientId ? "hidden md:flex" : "flex"
                )}>
                    <div className="p-4 border-b bg-white">
                        <div className="relative">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                            <Input placeholder="Search people..." className="pl-9 bg-slate-50" />
                        </div>
                    </div>
                    
                    <ScrollArea className="flex-1">
                        {loadingContacts ? (
                            <div className="p-4 space-y-4">
                                <div className="h-12 bg-muted animate-pulse rounded-lg" />
                                <div className="h-12 bg-muted animate-pulse rounded-lg" />
                            </div>
                        ) : contacts.length === 0 ? (
                            <div className="p-8 text-center text-muted-foreground text-sm">
                                No active contacts found.
                            </div>
                        ) : (
                            contacts.map((contact) => (
                                <button
                                    type="button"
                                    key={contact.id}
                                    onClick={() => selectConversation(contact.id)}
                                    aria-current={selectedRecipientId === contact.id ? "true" : undefined}
                                    className={cn(
                                        "w-full text-left p-4 flex items-center gap-3 cursor-pointer border-b hover:bg-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                        selectedRecipientId === contact.id ? "bg-white border-l-4 border-l-primary" : "border-l-4 border-l-transparent"
                                    )}
                                >
                                    <Avatar>
                                        <AvatarImage src={contact.avatar} className="object-cover" />
                                        <AvatarFallback>{contact.name.substring(0, 2).toUpperCase()}</AvatarFallback>
                                    </Avatar>
                                    <span className="flex-1 min-w-0">
                                        <span className="block font-semibold text-sm truncate">{contact.name}</span>
                                        <span className="block text-xs text-muted-foreground truncate">
                                            {contact.specialization || contact.role}
                                        </span>
                                    </span>
                                </button>
                            ))
                        )}
                    </ScrollArea>
                </div>

                {/* RIGHT: CHAT WINDOW */}
                <div className={cn(
                    "flex-1 flex flex-col bg-white",
                    !selectedRecipientId ? "hidden md:flex" : "flex"
                )}>
                    {selectedRecipientId && activeContact ? (
                        <>
                            {/* Header */}
                            <div className="p-4 border-b flex justify-between items-center bg-slate-50/30">
                                <div className="flex items-center gap-3">
                                    <Button 
                                        variant="ghost" size="icon" className="md:hidden"
                                        aria-label={messagesContent.backToContacts}
                                        onClick={() => selectConversation(null)}
                                    >
                                        <ChevronLeft className="h-5 w-5" />
                                    </Button>
                                    <Avatar className="h-10 w-10 border shadow-sm">
                                        <AvatarImage src={activeContact.avatar} className="object-cover" />
                                        <AvatarFallback>{activeContact.name.substring(0, 2)}</AvatarFallback>
                                    </Avatar>
                                    <div>
                                        <h3 className="font-semibold text-sm">{activeContact.name}</h3>
                                        <div className="flex items-center gap-2">
                                            <span className="h-2 w-2 bg-green-500 rounded-full animate-pulse" />
                                            <span className="text-xs text-muted-foreground">Secure Connection</span>
                                        </div>
                                    </div>
                                </div>
                                <div className="flex gap-2">
                                    <Button variant="outline" size="sm" onClick={() => navigate(`/consultation?patientName=${activeContact.name}`)}>
                                        <Video className="h-4 w-4 mr-2" /> 
                                        Video Call
                                    </Button>
                                </div>
                            </div>

                            {/* Messages Area */}
                            <ScrollArea className="flex-1 p-4">
                                {loadingMessages ? (
                                    <div className="flex justify-center py-10"><Loader2 className="h-8 w-8 animate-spin text-muted" /></div>
                                ) : messages.length === 0 ? (
                                    <div className="text-center text-muted-foreground py-20 flex flex-col items-center">
                                        <div className="h-16 w-16 bg-slate-100 rounded-full flex items-center justify-center mb-4">
                                            <Lock className="h-8 w-8 text-slate-300" />
                                        </div>
                                        <p>Encrypted history with {activeContact.name}.</p>
                                    </div>
                                ) : (
                                    <div className="space-y-4">
                                        {messages.map((msg, idx) => {
                                            const isMe = msg.senderId === currentUser.id;
                                            const content = chatMessageText(msg) ?? messagesContent.unreadableMessage;
                                            const displayTime = msg.timestamp ? new Date(msg.timestamp).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) : "";
                                            
                                            return (
                                                <div key={idx} className={cn("flex w-full", isMe ? "justify-end" : "justify-start")}>
                                                    <div className={cn(
                                                        "max-w-[70%] rounded-2xl px-4 py-3 text-sm shadow-sm",
                                                        isMe ? "bg-primary text-primary-foreground rounded-tr-none" : "bg-slate-100 text-slate-900 rounded-tl-none"
                                                    )}>
                                                        <p>{content}</p>
                                                        <div className={cn(
                                                            "text-[10px] mt-1 flex items-center gap-1",
                                                            isMe ? "text-primary-foreground/70 justify-end" : "text-slate-500"
                                                        )}>
                                                            {displayTime}
                                                            {isMe && <CheckCheck className="h-3 w-3" />}
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                        <div ref={messagesEndRef} />
                                    </div>
                                )}
                            </ScrollArea>

                            {/* Input Area */}
                            <div className="p-4 border-t bg-slate-50/50">
                                <div className="flex gap-2">
                                    <Button variant="ghost" size="icon" className="shrink-0 text-muted-foreground">
                                        <Paperclip className="h-5 w-5" />
                                    </Button>
                                    <Input 
                                        placeholder={`Message ${activeContact.name}...`} 
                                        className="bg-white"
                                        value={inputMessage}
                                        maxLength={CHAT_MESSAGE_MAX_LENGTH}
                                        aria-describedby={inputMessage.length > CHAT_MESSAGE_MAX_LENGTH * 0.9 ? "message-length" : undefined}
                                        onChange={(e) => updateDraft(e.target.value)}
                                        onKeyDown={(e) => e.key === 'Enter' && handleSendMessage()}
                                    />
                                    <Button onClick={handleSendMessage} aria-label={messagesContent.sendLabel}
                                        disabled={!buildChatMessagePayload(selectedRecipientId, inputMessage)}>
                                        <Send className="h-4 w-4" />
                                    </Button>
                                </div>
                                {inputMessage.length > CHAT_MESSAGE_MAX_LENGTH * 0.9 && (
                                    <p id="message-length" className="text-xs text-muted-foreground mt-1 text-right">
                                        {messagesContent.lengthLimit.replace('{count}', String(inputMessage.length)).replace('{max}', String(CHAT_MESSAGE_MAX_LENGTH))}
                                    </p>
                                )}
                                <p className="text-[10px] text-center text-muted-foreground mt-2 flex items-center justify-center gap-1">
                                    <Lock className="h-3 w-3" /> {messagesContent.encryptionNotice}
                                </p>
                            </div>
                        </>
                    ) : (
                        <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground bg-slate-50/30">
                            <div className="h-20 w-20 bg-slate-100 rounded-full flex items-center justify-center mb-6">
                                <User className="h-10 w-10 text-slate-300" />
                            </div>
                            <h3 className="font-semibold text-lg text-slate-700">Select a Contact</h3>
                            <p className="text-sm max-w-xs text-center mt-2">
                                Choose a patient or doctor from the sidebar to start a secure conversation.
                            </p>
                        </div>
                    )}
                </div>
            </div>
        </DashboardLayout>
    );
}
