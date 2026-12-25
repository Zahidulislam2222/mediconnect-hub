import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { getCurrentUser } from 'aws-amplify/auth';
import { AlertCircle, CalendarDays, Check, ChevronLeft, Loader2, Lock, RefreshCw, Search, Send, User } from "lucide-react";

import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { api, HttpResponseError, isTransientFailure, serviceMessage } from "@/lib/api";
import { buildChatMessagePayload, chatMessageText, newMessageId, CHAT_MESSAGE_MAX_LENGTH, MESSAGE_ID_REUSED, type ChatMessagePayload } from "@/lib/chat-contract";
import { messagesContent as copy, withContactName } from "@/lib/messages-content";
import { getUser, clearAllSensitive } from "@/lib/secure-storage";
import { useChatConnection } from "@/hooks/use-chat-connection";
import { useSignOut } from "@/hooks/use-sign-out";
import { useToast } from "@/hooks/use-toast";

interface Contact { id: string; name: string; avatar: string; detail: string }
interface Message { arrivedLater?: true; messageId?: string; senderId: string; text?: string; timestamp: string; resource?: { payload?: Array<{ contentString?: unknown }> } }
/** A message of this page that the service has not confirmed; it stays with its own recipient until sent or removed. */
interface Outgoing { payload: ChatMessagePayload; startedAt: number; state: 'sending' | 'failed' | 'unconfirmed' }
type Loading = 'loading' | 'ready' | 'failed';

const inOrder = (messages: Message[]) => messages.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
const isUnauthorized = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('401') || message.includes('The user is not authenticated');
};

const keyOf = (message: Message) => message.messageId ?? `${message.senderId} ${message.timestamp}`;

export default function Messages() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const { toast } = useToast();
    const signOut = useSignOut();
    const messagesEndRef = useRef<HTMLDivElement>(null);

    const [currentUser, setCurrentUser] = useState<{ id: string; name?: string; avatar?: string } | null>(null);
    const [userRole, setUserRole] = useState<'patient' | 'doctor'>('patient');
    const [contacts, setContacts] = useState<Contact[]>([]);
    const [contactsState, setContactsState] = useState<Loading>('loading');
    const [search, setSearch] = useState("");
    const [selectedRecipientId, setSelectedRecipientId] = useState<string | null>(null);
    const [messages, setMessages] = useState<Message[]>([]);
    const [historyState, setHistoryState] = useState<Loading>('ready');
    const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
    const [inputMessage, setInputMessage] = useState("");
    // The open conversation, read by work that finishes after the user switched contact (T7-22 reviews 1-2).
    const selectedRecipientRef = useRef<string | null>(null);
    const historyRequest = useRef(0);

    // Derived, so no render can show the previous contact's name over the new conversation (T7-23).
    const activeContact = contacts.find(contact => contact.id === selectedRecipientId) ?? null;
    const visibleContacts = contacts.filter(contact => contact.name.toLowerCase().includes(search.trim().toLowerCase()));

    /** Opens a conversation. The draft and the previous history are cleared so nothing typed or shown for one
     * contact can be sent to, or seen under, another. */
    const selectConversation = useCallback((recipientId: string | null) => {
        if (recipientId === selectedRecipientRef.current) return;
        selectedRecipientRef.current = recipientId;
        setInputMessage("");
        setMessages([]);
        setSelectedRecipientId(recipientId);
    }, []);

    // --- 1. CONTACTS, FROM THE USER'S APPOINTMENTS ---
    const loadContacts = useCallback(async () => {
        setContactsState('loading');
        try {
            const authUser = await getCurrentUser();
            const storedUser = getUser<{ role?: string; name?: string; avatar?: string }>() || {};
            const isDoctor = storedUser.role === 'doctor';
            setCurrentUser({ ...storedUser, id: authUser.userId });
            setUserRole(isDoctor ? 'doctor' : 'patient');

            const answer = await api.get(`/appointments?${isDoctor ? 'doctorId' : 'patientId'}=${authUser.userId}`);
            const appointments: any[] = answer?.existingBookings || (Array.isArray(answer) ? answer : []);
            const found = new Map<string, Contact>();
            for (const item of appointments) {
                const id = isDoctor ? item.patientId : item.doctorId;
                if (!id || found.has(id)) continue;
                found.set(id, { id, name: (isDoctor ? item.patientName : item.doctorName) || copy.unknownContact, avatar: "",
                    detail: isDoctor ? copy.rolePatient : item.specialization || copy.roleDoctor });
            }
            // Photos are optional: a profile that cannot be read leaves the initials.
            await Promise.all([...found.values()].map(async contact => {
                const answer = await api.get(isDoctor ? `/patients/${contact.id}` : `/doctors/${contact.id}`).catch(() => null);
                const profile = answer?.Item || answer;
                if (profile?.avatar) contact.avatar = profile.avatar;
                if (!isDoctor && profile?.specialization) contact.detail = profile.specialization;
            }));
            setContacts([...found.values()]);
            setContactsState('ready');

            // Opened from an appointment card: go straight to that person.
            const target = appointments.find(item => item.appointmentId === searchParams.get("appointmentId"));
            const person = target && (isDoctor ? target.patientId : target.doctorId);
            if (person) selectConversation(person);
        } catch (error) {
            console.error("Contacts could not be loaded");
            setContactsState('failed');
            if (isUnauthorized(error)) { clearAllSensitive(); navigate("/auth"); }
        }
    }, [navigate, searchParams, selectConversation]);
    // Once per visit; a retry is the user's choice.
    const started = useRef(false);
    useEffect(() => {
        if (started.current) return;
        started.current = true;
        void loadContacts();
    }, [loadContacts]);

    // --- 2. HISTORY ---
    const userId = currentUser?.id;
    /** Everything the service stored up to this time is on screen, in the conversation it belongs to. */
    const checked = useRef<{ recipientId: string; at: string } | null>(null);
    /** Returns the loaded messages, or null when they could not be read or another conversation was opened. `quiet`: a look the
     * user did not ask for; it shows no loading line, and its failure leaves the conversation as it is. */
    const loadHistory = useCallback(async (recipientId: string, quiet = false): Promise<Message[] | null> => {
        const request = ++historyRequest.current;
        const current = () => request === historyRequest.current && selectedRecipientRef.current === recipientId;
        if (!quiet) setHistoryState('loading');
        try {
            const answer = await api.get(`/chat/history?recipientId=${encodeURIComponent(recipientId)}`);
            if (!Array.isArray(answer)) throw new Error('INVALID_HISTORY');
            if (!current()) return null;
            // A message just sent or announced may be missing from the answer; it stays on screen, in its place. The answer holds
            // the latest messages only: one from before them goes, or the messages in between would be missing without a sign.
            const inAnswer = (sent: Message) => answer.some((message: Message) => message.messageId ? message.messageId === sent.messageId
                : message.senderId === sent.senderId && message.text === sent.text);
            setMessages(list => {
                const kept = list.filter(message => message.arrivedLater && !(message.timestamp < answer[0]?.timestamp) && !inAnswer(message));
                return kept.length ? inOrder([...answer, ...kept]) : answer;
            });
            // An unconfirmed message that the service does have is no longer in doubt.
            const stored = new Set(answer.map((message: Message) => message.messageId));
            setOutgoing(list => list.filter(item => item.state === 'sending' || !stored.has(item.payload.messageId)));
            // What came later is asked for from here. A message sent or announced since then says nothing about the ones before it.
            checked.current = { recipientId, at: answer.reduce((latest: string, message: Message) => message.timestamp > latest ? message.timestamp : latest, new Date(0).toISOString()) };
            setHistoryState('ready');
            return answer;
        } catch {
            if (current() && !quiet) setHistoryState('failed');
            return null;
        }
    }, []);
    useEffect(() => {
        if (selectedRecipientId) void loadHistory(selectedRecipientId);
        return () => { historyRequest.current++; };
    }, [selectedRecipientId, loadHistory]);

    const shown = useRef(messages);
    shown.current = messages;
    /** Reads only what came after the last complete answer, and leaves the list alone when there is nothing. False: it could not be read. */
    const readMissed = useCallback(async (recipientId: string): Promise<boolean> => {
        const request = historyRequest.current;
        let since = checked.current?.recipientId === recipientId ? checked.current.at : new Date(0).toISOString();
        try {
            // One answer holds a limited number of messages; the service says when more follow, even if this page is known already.
            const known = new Set(shown.current.map(keyOf));
            for (let more = true; more;) {
                const answer = await api.get(`/chat/history?recipientId=${encodeURIComponent(recipientId)}&since=${encodeURIComponent(since)}`);
                // Another conversation or a complete read has replaced the list; that read answers for itself.
                if (selectedRecipientRef.current !== recipientId || historyRequest.current !== request) return true;
                if (!Array.isArray(answer?.messages) || typeof answer.checkedAt !== 'string') throw new Error('INVALID_HISTORY');
                const missed: Message[] = answer.messages.filter((message: Message) => !known.has(keyOf(message)));
                more = answer.more === true;
                if (more && !(answer.checkedAt > since)) throw new Error('INVALID_HISTORY');
                since = answer.checkedAt;
                // Kept at once: a later page that fails is asked for again from here.
                checked.current = { recipientId, at: since };
                if (!missed.length) continue;
                missed.forEach(message => known.add(keyOf(message)));
                setMessages(list => {
                    const present = new Set(list.map(keyOf));
                    const added = missed.filter(message => !present.has(keyOf(message)));
                    return added.length ? inOrder([...list, ...added.map(message => ({ ...message, arrivedLater: true as const }))]) : list;
                });
                setOutgoing(list => list.filter(item => item.state === 'sending' || !missed.some(message => message.messageId === item.payload.messageId)));
            }
            return true;
        } catch { return false; }
    }, []);

    // Only the list scrolls: scrollIntoView would also move the page, so that on a low screen its head and the contacts leave the picture.
    useEffect(() => {
        const list = messagesEndRef.current?.closest('[data-radix-scroll-area-viewport]');
        list?.scrollTo?.({ top: list.scrollHeight, behavior: 'smooth' });
    }, [messages, outgoing]);

    // --- 3. LIVE UPDATES ---
    const connection = useChatConnection(userId, {
        // Whatever arrived while there was no connection is read once it stands. That replaces a read under way, which may have
        // been answered before the last message, so the loading line is then kept until the new answer.
        onOpen: async () => {
            const recipient = selectedRecipientRef.current;
            if (!recipient) return true;
            if (historyState === 'ready') return readMissed(recipient);
            return await loadHistory(recipient, historyState !== 'loading') !== null;
        },
        onMessage: data => {
            // Only messages of the conversation on screen are shown.
            if (data.senderId !== selectedRecipientRef.current) return;
            // A history answer that was on its way already may lack it, so it is kept like a message sent meanwhile.
            setMessages(shown => shown.some(message => message.messageId && data.messageId ? message.messageId === data.messageId
                : message.timestamp === data.timestamp && message.text === data.text) ? shown : inOrder([...shown, { ...data, arrivedLater: true as const }]));
        },
    });

    // --- 4. SENDING ---
    const nameOf = (recipientId: string) => contacts.find(contact => contact.id === recipientId)?.name || copy.unknownContact;
    const settle = (id: string, state?: Outgoing['state']) => setOutgoing(list => state
        ? list.map(item => item.payload.messageId === id ? { ...item, state } : item)
        : list.filter(item => item.payload.messageId !== id));

    const deliver = async (payload: ChatMessagePayload, idRefused = false): Promise<void> => {
        const id = payload.messageId;
        const startedAt = Date.now();
        // A resend keeps the id of the first attempt, so the service can recognise a message it already has (T8-56).
        setOutgoing(list => [...list.filter(item => item.payload.messageId !== id), { payload, startedAt, state: 'sending' }]);
        try {
            // Both answers, "Sent" and "Already sent", mean the service has the message once.
            const answer = await api.post('/chat/ws-event', payload);
            settle(id);
            if (selectedRecipientRef.current === payload.recipientId && userId) {
                // A repeated send can already be in the history that was read in between.
                setMessages(list => list.some(message => message.messageId === id) ? list
                    : inOrder([...list, { arrivedLater: true as const, messageId: id, senderId: userId, text: payload.content, timestamp: answer?.timestamp ?? new Date(startedAt).toISOString() }]));
            }
        } catch (error) {
            // The id already belongs to a different message, so nothing was stored: send once more under a new id.
            if (!idRefused && error instanceof HttpResponseError && error.code === MESSAGE_ID_REUSED) {
                settle(id);
                return deliver({ ...payload, messageId: newMessageId() }, true);
            }
            // No definite answer (time-out, 5xx): the service may have saved the message, so do not call it "not sent".
            const unconfirmed = isTransientFailure(error);
            settle(id, unconfirmed ? 'unconfirmed' : 'failed');
            const name = nameOf(payload.recipientId);
            toast({ variant: "destructive", title: unconfirmed ? copy.sendUnconfirmedTitle : copy.sendFailedTitle,
                description: (unconfirmed ? undefined : serviceMessage(error)) ?? withContactName(unconfirmed ? copy.sendUnconfirmedDescription : copy.sendFailedDescription, name) });
            // Show what the service really has, next to the message in question.
            if (unconfirmed && selectedRecipientRef.current === payload.recipientId) await loadHistory(payload.recipientId);
        }
    };

    const handleSendMessage = () => {
        if (!userId) return;
        const payload = buildChatMessagePayload(selectedRecipientId, inputMessage, newMessageId());
        if (!payload) return;
        setInputMessage("");
        void deliver(payload);
    };

    const time = (timestamp: string) => {
        const date = new Date(timestamp);
        return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    };
    // `relative` keeps the hidden screen-reader words inside: outside they stretched the frame around the list, and the newest message scrolled out of view.
    const bubble = (mine: boolean) => cn("relative max-w-[70%] rounded-2xl px-4 py-3 text-sm shadow-sm break-words",
        mine ? "bg-primary text-primary-foreground rounded-tr-none" : "bg-muted text-foreground rounded-tl-none");
    const waiting = outgoing.filter(item => item.payload.recipientId === selectedRecipientId);
    const nearLimit = inputMessage.length > CHAT_MESSAGE_MAX_LENGTH * 0.9;
    const connectionText = { live: copy.connectionLive, open: copy.connectionOpen, connecting: copy.connectionConnecting, offline: copy.connectionOffline }[connection];

    return (
        <DashboardLayout title={copy.pageTitle} subtitle={copy.pageSubtitle} userRole={userRole}
            userName={currentUser?.name ?? ""} userAvatar={currentUser?.avatar ?? ""} onLogout={signOut}>
            <div className="h-[calc(100vh-12rem)] min-h-[600px] flex rounded-xl overflow-hidden border border-border/50 bg-card shadow-sm animate-fade-in">

                {/* CONTACTS */}
                <section aria-label={copy.contactsLabel} className={cn("w-full md:w-80 border-r border-border/50 bg-background flex-col",
                    selectedRecipientId ? "hidden md:flex" : "flex")}>
                    <div className="p-4 border-b bg-card">
                        <div className="relative">
                            <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                            <Input type="search" aria-label={copy.searchLabel} placeholder={copy.searchPlaceholder} className="pl-9"
                                value={search} onChange={event => setSearch(event.target.value)} />
                        </div>
                    </div>
                    <ScrollArea className="flex-1">
                        {contactsState === 'loading' ? (
                            <div className="p-4 space-y-4">
                                <p role="status" className="sr-only">{copy.contactsLoading}</p>
                                <div className="h-12 bg-muted animate-pulse rounded-lg" />
                                <div className="h-12 bg-muted animate-pulse rounded-lg" />
                            </div>
                        ) : contactsState === 'failed' ? (
                            <div className="p-8 text-center text-sm space-y-3">
                                <p role="alert">{copy.contactsFailed}</p>
                                <Button variant="outline" size="sm" onClick={() => void loadContacts()}>{copy.retry}</Button>
                            </div>
                        ) : visibleContacts.length === 0 ? (
                            <p role="status" className="p-8 text-center text-muted-foreground text-sm">
                                {contacts.length === 0 ? copy.noContacts : copy.noSearchResults}
                            </p>
                        ) : visibleContacts.map(contact => (
                            <button type="button" key={contact.id} onClick={() => selectConversation(contact.id)}
                                aria-current={selectedRecipientId === contact.id ? "true" : undefined}
                                className={cn("w-full text-left p-4 flex items-center gap-3 border-b border-l-4 hover:bg-card transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                                    selectedRecipientId === contact.id ? "bg-card border-l-primary" : "border-l-transparent")}>
                                <Avatar aria-hidden="true">
                                    <AvatarImage src={contact.avatar} alt="" className="object-cover" />
                                    <AvatarFallback>{contact.name.substring(0, 2).toUpperCase()}</AvatarFallback>
                                </Avatar>
                                <span className="flex-1 min-w-0">
                                    <span className="block font-semibold text-sm truncate">{contact.name}</span>
                                    <span className="block text-xs text-muted-foreground truncate">{contact.detail}</span>
                                </span>
                            </button>
                        ))}
                    </ScrollArea>
                </section>

                {/* CONVERSATION */}
                {activeContact ? (
                    <section aria-label={withContactName(copy.conversationLabel, activeContact.name)} className="flex-1 min-w-0 flex flex-col bg-card">
                        <div className="p-4 border-b flex flex-wrap justify-between items-center gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                                <Button variant="ghost" size="icon" className="md:hidden" aria-label={copy.backToContacts}
                                    onClick={() => selectConversation(null)}>
                                    <ChevronLeft aria-hidden="true" className="h-5 w-5" />
                                </Button>
                                <Avatar aria-hidden="true" className="h-10 w-10 border shadow-sm">
                                    <AvatarImage src={activeContact.avatar} alt="" className="object-cover" />
                                    <AvatarFallback>{activeContact.name.substring(0, 2)}</AvatarFallback>
                                </Avatar>
                                <div className="min-w-0">
                                    <h2 className="font-semibold text-sm truncate">{activeContact.name}</h2>
                                    <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
                                        <span aria-hidden="true" className={cn("h-2 w-2 rounded-full", connection === 'live' ? "bg-success" : "bg-muted-foreground")} />
                                        {connectionText}
                                    </p>
                                </div>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {(connection === 'offline' || connection === 'open') && (
                                    <Button variant="outline" size="sm" disabled={historyState === 'loading'} onClick={() => void loadHistory(activeContact.id)}>
                                        <RefreshCw aria-hidden="true" className="h-4 w-4 mr-2" />{copy.refresh}
                                    </Button>
                                )}
                                {/* A video visit starts from its appointment, which this page does not know. */}
                                <Button variant="outline" size="sm" onClick={() => navigate(userRole === 'doctor' ? '/patient-queue' : '/appointments')}>
                                    <CalendarDays aria-hidden="true" className="h-4 w-4 mr-2" />{copy.openAppointments}
                                </Button>
                            </div>
                        </div>

                        <ScrollArea className="flex-1 min-h-0 p-4">
                            {historyState === 'loading' && (
                                <p role="status" className="flex justify-center py-4 text-muted-foreground">
                                    <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin" /><span className="sr-only">{copy.historyLoading}</span>
                                </p>
                            )}
                            {historyState === 'failed' && (
                                <div className="py-6 text-center text-sm space-y-3">
                                    <p role="alert">{copy.historyFailed}</p>
                                    <Button variant="outline" size="sm" onClick={() => void loadHistory(activeContact.id)}>{copy.retry}</Button>
                                </div>
                            )}
                            {historyState === 'ready' && messages.length === 0 && waiting.length === 0 && (
                                <p className="text-center text-muted-foreground py-20">{withContactName(copy.emptyConversation, activeContact.name)}</p>
                            )}
                            <div role="log" aria-label={withContactName(copy.conversationLabel, activeContact.name)} className="space-y-4">
                                {messages.map((message, index) => {
                                    const mine = message.senderId === userId;
                                    return (
                                        <div key={index} className={cn("flex w-full", mine ? "justify-end" : "justify-start")}>
                                            <div className={bubble(mine)}>
                                                <span className="sr-only">{mine ? copy.sentByYou : activeContact.name}: </span>
                                                <p className="whitespace-pre-wrap">{chatMessageText(message) ?? copy.unreadableMessage}</p>
                                                <p className="text-xs mt-1 flex items-center gap-1 justify-end">
                                                    {time(message.timestamp)}
                                                    {mine && <><Check aria-hidden="true" className="h-3 w-3" /><span className="sr-only">{copy.sent}</span></>}
                                                </p>
                                            </div>
                                        </div>
                                    );
                                })}
                                {waiting.map(item => (
                                    <div key={item.payload.messageId} className="flex w-full flex-col items-end gap-1">
                                        <div className={cn(bubble(true), item.state !== 'sending' && "bg-card text-foreground border border-destructive")}>
                                            <span className="sr-only">{copy.sentByYou}: </span>
                                            <p className="whitespace-pre-wrap">{item.payload.content}</p>
                                            <p className="text-xs mt-1 flex items-center gap-1 justify-end">
                                                {item.state !== 'sending' && <AlertCircle aria-hidden="true" className="h-3 w-3 text-destructive" />}
                                                {{ sending: copy.sending, failed: copy.notSent, unconfirmed: copy.notConfirmed }[item.state]}
                                            </p>
                                        </div>
                                        {item.state !== 'sending' && (
                                            <div className="flex gap-2">
                                                <Button variant="outline" size="sm" onClick={() => void deliver(item.payload)}>{copy.sendAgain}</Button>
                                                <Button variant="ghost" size="sm" onClick={() => settle(item.payload.messageId)}>{copy.discard}</Button>
                                            </div>
                                        )}
                                    </div>
                                ))}
                                <div ref={messagesEndRef} />
                            </div>
                        </ScrollArea>

                        <form className="p-4 border-t" onSubmit={event => { event.preventDefault(); handleSendMessage(); }}>
                            <div className="flex gap-2">
                                <Input aria-label={withContactName(copy.inputLabel, activeContact.name)}
                                    placeholder={withContactName(copy.inputPlaceholder, activeContact.name)} value={inputMessage}
                                    maxLength={CHAT_MESSAGE_MAX_LENGTH} aria-describedby={nearLimit ? "message-length" : undefined}
                                    onChange={event => setInputMessage(event.target.value)} />
                                <Button type="submit" aria-label={copy.sendLabel} disabled={!buildChatMessagePayload(selectedRecipientId, inputMessage, '')}>
                                    <Send aria-hidden="true" className="h-4 w-4" />
                                </Button>
                            </div>
                            {nearLimit && (
                                <p id="message-length" className="text-xs text-muted-foreground mt-1 text-right">
                                    {copy.lengthLimit.replace('{count}', String(inputMessage.length)).replace('{max}', String(CHAT_MESSAGE_MAX_LENGTH))}
                                </p>
                            )}
                            <p className="text-xs text-center text-muted-foreground mt-2 flex items-center justify-center gap-1">
                                <Lock aria-hidden="true" className="h-3 w-3" /> {copy.encryptionNotice}
                            </p>
                        </form>
                    </section>
                ) : (
                    <div className="hidden md:flex flex-1 flex-col items-center justify-center text-muted-foreground">
                        <div className="h-20 w-20 bg-muted rounded-full flex items-center justify-center mb-6">
                            <User aria-hidden="true" className="h-10 w-10" />
                        </div>
                        <h2 className="font-semibold text-lg text-foreground">{copy.selectTitle}</h2>
                        <p className="text-sm max-w-xs text-center mt-2">{copy.selectDescription}</p>
                    </div>
                )}
            </div>
        </DashboardLayout>
    );
}
