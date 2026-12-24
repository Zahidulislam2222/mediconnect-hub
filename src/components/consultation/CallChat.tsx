import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useChatConnection } from "@/hooks/use-chat-connection";
import settings from "@/config/call-chat.json";
import copy from "@/content/call-chat.json";
import { api, HttpResponseError, isTransientFailure } from "@/lib/api";
import { buildChatMessagePayload, CHAT_MESSAGE_MAX_LENGTH, chatMessageText, newMessageId, type ChatMessagePayload } from "@/lib/chat-contract";
import { cn } from "@/lib/utils";

interface StoredMessage { messageId?: string; senderId: string; text?: string; timestamp: string }
interface Outgoing { payload: ChatMessagePayload; at: string; state: "sending" | "failed" | "unconfirmed" }

const TOO_MANY_REQUESTS = 429;
const REFUSED = 403;
const NEAR_END_PX = 40;
const keyOf = (message: StoredMessage) => message.messageId ?? `${message.senderId} ${message.timestamp}`;
/** Adds lines that are not shown yet. Nothing is ever taken away: an answer may be older than a line sent meanwhile. */
function withNew(shown: StoredMessage[], more: StoredMessage[]) {
  const known = new Set(shown.map(keyOf));
  const added = more.filter(message => !known.has(keyOf(message)));
  return added.length ? [...shown, ...added].sort((a, b) => a.timestamp.localeCompare(b.timestamp)) : shown;
}

/**
 * The chat beside a video call. It uses the same service as the Messages page, so every line is stored. It asks for new lines
 * as soon as the live connection announces one, and at an interval as well, because that connection can be missing (T7-26). `visible`: the person sees
 * the chat now; `onArrival` names how many lines of the other person came in since the chat was opened.
 */
export function CallChat({ appointmentId, userId, isDoctor, visible = true, onArrival }: {
  appointmentId: string; userId: string; isDoctor: boolean; visible?: boolean; onArrival?: (count: number) => void;
}) {
  const [other, setOther] = useState<string | null>(null);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const [problem, setProblem] = useState<"unavailable" | "refreshFailed" | null>(null);
  const [text, setText] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const arrival = useRef(onArrival);
  arrival.current = onArrival;
  const lookNow = useRef<(senderId?: string) => void>(() => undefined);
  useChatConnection(userId, { onMessage: message => lookNow.current(message.senderId), onOpen: async () => { lookNow.current(); return true; } });

  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let person: string | null = null;
    let since: string | null = null; // The service's own time of its last answer.
    const seen = new Set<string>();
    let opened = false;
    let looking = false;
    let paused = false; // The service asked for fewer requests: only the interval counts.
    let announced = false; // Something was announced while an older answer was on its way.
    const look = async () => {
      let wait = settings.refreshSeconds;
      looking = true;
      announced = false;
      paused = false;
      try {
        if (!person) {
          const answer = await api.get(`/appointments?${isDoctor ? "doctorId" : "patientId"}=${encodeURIComponent(userId)}`);
          const list: any[] = answer?.existingBookings || (Array.isArray(answer) ? answer : []);
          const visit = list.find(item => item.appointmentId === appointmentId);
          person = (isDoctor ? visit?.patientId : visit?.doctorId) ?? null;
          if (gone) return;
          if (!person) throw new Error("VISIT_NOT_FOUND");
          setOther(person);
        }
        const answer = await api.get(`/chat/history?recipientId=${encodeURIComponent(person)}${since ? `&since=${encodeURIComponent(since)}` : ""}`);
        if (gone) return;
        // Without `since` the service sends the whole list; a service that does not know `since` always does.
        const history: StoredMessage[] = Array.isArray(answer) ? answer : answer?.messages;
        if (!Array.isArray(history)) throw new Error("INVALID_HISTORY");
        const fresh = history.filter(message => message.senderId !== userId && !seen.has(keyOf(message)));
        fresh.forEach(message => seen.add(keyOf(message)));
        if (opened && fresh.length) arrival.current?.(fresh.length);
        opened = true;
        const last = history.reduce((latest, message) => message.timestamp > latest ? message.timestamp : latest, since ?? new Date(0).toISOString());
        since = Array.isArray(answer) ? last : answer.checkedAt ?? last;
        setMessages(shown => withNew(shown, history));
        const stored = new Set(history.map((message: StoredMessage) => message.messageId));
        setOutgoing(list => list.some(item => stored.has(item.payload.messageId)) ? list.filter(item => !stored.has(item.payload.messageId)) : list);
        setProblem(null);
      } catch (error) {
        if (error instanceof HttpResponseError && error.status === TOO_MANY_REQUESTS) { wait = settings.tooManyRequestsSeconds; paused = true; }
        // Without a care link the service refuses every look and records it, so asking again helps nobody.
        const refused = error instanceof HttpResponseError && error.status === REFUSED;
        if (!gone) setProblem(person && !refused ? "refreshFailed" : "unavailable");
        if (refused) { lookNow.current = () => undefined; return; }
        announced = false; // A service in trouble is asked at the interval only.
      }
      looking = false;
      if (gone) return;
      if (announced) void look();
      else timer = setTimeout(() => void look(), wait * 1000);
    };
    lookNow.current = senderId => {
      if (paused || (senderId && person && senderId !== person)) return; // Somebody else wrote.
      announced = true;
      if (looking) return;
      clearTimeout(timer);
      void look();
    };
    void look();
    return () => { gone = true; clearTimeout(timer); lookNow.current = () => undefined; };
  }, [appointmentId, userId, isDoctor]);

  // Only the chat scrolls: scrollIntoView would also move the page with the call's own buttons. Somebody who reads older
  // lines is left there, except when they send a line themselves.
  const atEnd = useRef(true);
  useEffect(() => { if (visible && atEnd.current && log.current) log.current.scrollTop = log.current.scrollHeight; }, [messages, outgoing, visible]);

  const deliver = useCallback(async (payload: ChatMessagePayload) => {
    const id = payload.messageId;
    const at = new Date().toISOString();
    setOutgoing(list => [...list.filter(item => item.payload.messageId !== id), { payload, at, state: "sending" }]);
    try {
      const answer = await api.post("/chat/ws-event", payload);
      setMessages(shown => withNew(shown, [{ messageId: id, senderId: userId, text: payload.content, timestamp: answer?.timestamp ?? at }]));
      setOutgoing(list => list.filter(item => item.payload.messageId !== id));
    } catch (error) {
      // Without a definite answer the service may have the line; sending it again under the same id stores it only once.
      const state = isTransientFailure(error) ? "unconfirmed" : "failed";
      setOutgoing(list => list.map(item => item.payload.messageId === id ? { ...item, state } : item));
    }
  }, [userId]);

  const send = () => {
    const payload = buildChatMessagePayload(other, text, newMessageId());
    if (!payload) return;
    atEnd.current = true;
    setText("");
    void deliver(payload);
  };
  const time = (value: string) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const line = (own: boolean) => cn("max-w-[80%] p-3 rounded-2xl text-sm whitespace-pre-wrap break-words", own ? "bg-emerald-700 text-white" : "bg-slate-800 text-slate-200");

  return (
    <>
      <div ref={log} onScroll={({ currentTarget: box }) => { if (visible) atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX; }}
        tabIndex={0} role="log" aria-live="polite" aria-label={copy.logLabel} className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {!messages.length && !outgoing.length && !problem && <p className="text-xs text-slate-300">{copy.empty}</p>}
          {messages.map(message => {
            const own = message.senderId === userId;
            return (
              <div key={keyOf(message)} className={cn("flex flex-col", own ? "items-end" : "items-start")}>
                <div className={line(own)}><span className="sr-only">{own ? copy.you : copy.other}: </span>{chatMessageText(message) ?? copy.unreadable}</div>
                <span className="text-xs text-slate-300 mt-1">{time(message.timestamp)}</span>
              </div>
            );
          })}
          {outgoing.filter(item => !messages.some(message => message.messageId === item.payload.messageId)).map(({ payload, at, state }) => (
            <div key={payload.messageId} className="flex flex-col items-end">
              <div className={cn(line(true), "opacity-80")}><span className="sr-only">{copy.you}: </span>{payload.content}</div>
              {state === "sending" ? <span className="text-xs text-slate-300 mt-1">{time(at)}</span> : (
                <p role="alert" className="text-xs text-white mt-1">
                  {state === "failed" ? copy.notSent : copy.unconfirmed}{" "}
                  <button type="button" className="underline" onClick={() => void deliver(payload)}>{copy.tryAgain}</button>
                </p>
              )}
            </div>
          ))}
      </div>
      <form className="p-4 border-t border-white/10 bg-slate-900 space-y-2" onSubmit={event => { event.preventDefault(); send(); }}>
        {problem && <p role="status" className="text-xs text-slate-200">{copy[problem]}</p>}
        <div className="flex gap-2">
          <input aria-label={copy.inputLabel} placeholder={copy.placeholder} value={text} onChange={event => setText(event.target.value)} autoComplete="off" maxLength={CHAT_MESSAGE_MAX_LENGTH}
            className="flex-1 min-w-0 bg-slate-800 border-none rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-emerald-500 outline-none text-white placeholder:text-slate-300" />
          <Button type="submit" size="sm" className="bg-emerald-700 text-white hover:bg-emerald-800" disabled={!other || !text.trim()}>{copy.send}</Button>
        </div>
      </form>
    </>
  );
}
