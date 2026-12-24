import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Bot, Loader2, MessageCircle, RotateCcw, Send, Square, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { publicSiteRoutes } from '@/config/public-site-routing';
import { HttpResponseError, serviceMessage } from '@/lib/api';
import { assistantContent as copy, assistantSettings } from '@/lib/assistant-content';
import { chatbotApi, DAILY_LIMIT_REASONS, EMERGENCY_INTENT, type AssistantAnswer } from '@/lib/chatbot';
import { careText } from '@/lib/emergency';
import { SESSION_CLEARED_EVENT } from '@/lib/secure-storage';
import { cn } from '@/lib/utils';

interface Entry { id: number; author: 'user' | 'assistant'; text: string; emergency?: boolean; sources?: AssistantAnswer['sources'] }

/** The service's own text comes first: it ends with the emergency number for the person's region. */
function failureText(error: unknown): string {
    const explanation = careText(error, serviceMessage(error));
    if (explanation) return explanation;
    const status = error instanceof HttpResponseError ? error.status : undefined;
    if (status === 401) return copy.signedOut;
    // Any other 429 is a short general limit, which does not last until tomorrow.
    if (status === 429) return DAILY_LIMIT_REASONS.includes((error as HttpResponseError).message) ? copy.limitReached : copy.tooManyRequests;
    if (status === 400) return copy.refused;
    return copy.unavailable;
}

/** The floating AI assistant. It says it is an AI at all times and never blocks the page it floats over. */
export function ChatWidget() {
    const [isOpen, setIsOpen] = useState(false);
    const [entries, setEntries] = useState<Entry[]>([]);
    const [input, setInput] = useState('');
    const [writing, setWriting] = useState(false);
    const [notice, setNotice] = useState('');
    const [problem, setProblem] = useState('');
    const [remaining, setRemaining] = useState<number | null>(null);
    const session = useRef<string | undefined>(undefined);
    // The one request in flight. A stopped or replaced request no longer owns this, so its late answer is dropped.
    const request = useRef<AbortController | null>(null);
    const started = useRef(false);
    const nextId = useRef(0);
    const opener = useRef<HTMLButtonElement>(null);
    const box = useRef<HTMLInputElement>(null);
    const end = useRef<HTMLDivElement>(null);
    const returnFocus = useRef(false);

    useEffect(() => { end.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }); }, [entries, writing, problem]);
    useEffect(() => {
        if (isOpen) box.current?.focus();
        else if (returnFocus.current) { returnFocus.current = false; opener.current?.focus(); }
    }, [isOpen]);

    const cancel = () => { request.current?.abort(); request.current = null; };
    // The next person on this device must not see this conversation.
    useEffect(() => {
        const forget = () => {
            cancel();
            session.current = undefined; started.current = false;
            setIsOpen(false); setEntries([]); setInput(''); setWriting(false); setNotice(''); setProblem(''); setRemaining(null);
        };
        window.addEventListener(SESSION_CLEARED_EVENT, forget);
        return () => { window.removeEventListener(SESSION_CLEARED_EVENT, forget); cancel(); };
    }, []);

    const add = (entry: Omit<Entry, 'id'>) => setEntries(list => [...list, { ...entry, id: nextId.current++ }]);

    const ask = async (message: string | null, onFailure: () => void) => {
        cancel();
        const controller = new AbortController();
        request.current = controller;
        setWriting(true); setProblem('');
        try {
            const answer = await chatbotApi.sendMessage(message, session.current, controller.signal);
            if (request.current !== controller) return;
            session.current = answer.sessionId ?? session.current;
            setRemaining(answer.remaining ?? null);
            add({ author: 'assistant', text: answer.message, emergency: answer.intent === EMERGENCY_INTENT, sources: answer.sources });
        } catch (error) {
            if (request.current !== controller) return;
            setProblem(failureText(error));
            onFailure();
        } finally {
            if (request.current === controller) { request.current = null; setWriting(false); }
        }
    };

    const greet = () => {
        started.current = true;
        session.current = undefined;
        void ask(null, () => add({ author: 'assistant', text: copy.greeting }));
    };
    const open = () => {
        setIsOpen(true);
        if (!started.current) greet();
    };
    const close = () => { returnFocus.current = true; setIsOpen(false); };
    const restart = () => {
        setEntries([]); setInput(''); setRemaining(null); setNotice(copy.restarted);
        greet();
        box.current?.focus();
    };
    const stop = () => {
        cancel();
        setWriting(false); setNotice(copy.stopped);
        box.current?.focus();
    };
    const send = () => {
        const text = input.trim();
        if (!text || writing) return;
        setInput(''); setNotice('');
        add({ author: 'user', text });
        // The question goes back into the box, unless the user already typed something else.
        void ask(text, () => setInput(current => current || text));
        box.current?.focus();
    };

    if (!isOpen) {
        return (
            <Button ref={opener} onClick={open} aria-label={copy.openLabel} size="icon"
                className="fixed bottom-6 right-6 h-14 w-14 rounded-full shadow-elevated bg-accent text-accent-foreground z-50 hover:scale-105 transition-transform">
                <MessageCircle className="h-6 w-6" aria-hidden="true" />
            </Button>
        );
    }

    return (
        <Card role="dialog" aria-label={copy.title} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}
            className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 w-[calc(100vw-2rem)] max-w-[380px] h-[560px] max-h-[calc(100dvh-2rem)] rounded-2xl shadow-elevated z-50 flex flex-col overflow-hidden border-border">
            <div className="bg-accent text-accent-foreground p-3 flex justify-between items-center gap-2 flex-shrink-0">
                <p className="flex items-center gap-2 font-display font-semibold text-sm min-w-0">
                    <Bot aria-hidden="true" className="h-5 w-5 flex-shrink-0" /> {copy.title}
                </p>
                <div className="flex items-center gap-1">
                    {remaining !== null && <span className="text-xs whitespace-nowrap">{copy.remaining.replace('{count}', String(remaining))}</span>}
                    <Button variant="ghost" size="icon" className="h-8 w-8 rounded-xl" aria-label={copy.restartLabel} title={copy.restartLabel} onClick={restart}>
                        <RotateCcw aria-hidden="true" className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8 rounded-xl" aria-label={copy.closeLabel} title={copy.closeLabel} onClick={close}>
                        <X aria-hidden="true" className="h-4 w-4" />
                    </Button>
                </div>
            </div>
            <div className="px-4 py-2 border-b bg-muted text-xs text-foreground flex-shrink-0 space-y-1">
                <p>{copy.aiNotice}</p>
                <p>{copy.contactPrompt} <Link to={publicSiteRoutes.contact} className="font-medium text-primary underline">{copy.contactLabel}</Link></p>
            </div>

            {/* tabIndex: a scrollable region must be reachable with the keyboard. */}
            <div tabIndex={0} role="log" aria-live="polite" aria-label={copy.logLabel}
                className="flex-1 overflow-y-auto p-4 space-y-3 bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                {entries.map(entry => entry.emergency ? (
                    <div key={entry.id} role="alert" className="rounded-2xl border-2 border-destructive bg-card p-4 text-sm text-foreground">
                        <p className="flex items-center gap-2 font-semibold text-base">
                            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-destructive" /> {copy.emergencyTitle}
                        </p>
                        <p className="mt-2 whitespace-pre-wrap break-words">{entry.text}</p>
                        <SourceList sources={entry.sources} />
                    </div>
                ) : (
                    <div key={entry.id} data-author={entry.author} className={cn('flex', entry.author === 'user' ? 'justify-end' : 'justify-start')}>
                        <div className={cn('max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed',
                            entry.author === 'user' ? 'bg-primary text-primary-foreground rounded-br-md' : 'bg-muted text-foreground rounded-bl-md')}>
                            <span className="sr-only">{entry.author === 'user' ? copy.youLabel : copy.assistantLabel} </span>
                            <p className="whitespace-pre-wrap break-words">{entry.author === 'user' ? entry.text : <AnswerText text={entry.text} />}</p>
                            <SourceList sources={entry.sources} />
                        </div>
                    </div>
                ))}
                <div ref={end} />
            </div>

            <div className="p-3 border-t border-border bg-card flex-shrink-0 space-y-2">
                <div role="status" className="min-h-4 text-xs text-muted-foreground flex items-center gap-2">
                    {writing ? <><Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" /><span>{notice === copy.restarted ? `${notice} ` : ''}{copy.writing}</span></> : notice}
                </div>
                {problem && <p role="alert" className="text-sm text-foreground border-l-4 border-destructive pl-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words">{problem}</p>}
                <form className="flex gap-2" onSubmit={event => { event.preventDefault(); send(); }}>
                    <Input ref={box} aria-label={copy.inputLabel} value={input} onChange={event => setInput(event.target.value)}
                        placeholder={copy.placeholder} className="rounded-xl text-sm" maxLength={assistantSettings.messageMaxLength} autoComplete="off" />
                    {writing ? (
                        <Button type="button" variant="outline" size="icon" className="rounded-xl flex-shrink-0" aria-label={copy.stopLabel} title={copy.stopLabel} onClick={stop}>
                            <Square aria-hidden="true" className="h-4 w-4" />
                        </Button>
                    ) : (
                        <Button type="submit" disabled={!input.trim()} size="icon" className="rounded-xl flex-shrink-0" aria-label={copy.sendLabel}>
                            <Send aria-hidden="true" className="h-4 w-4" />
                        </Button>
                    )}
                </form>
            </div>
        </Card>
    );
}

/** The assistant marks important words as **bold**. Everything stays text; nothing is read as HTML. */
function AnswerText({ text }: { text: string }) {
    return <>{text.split(/\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*/).map((part, i) => i % 2 ? <strong key={i}>{part}</strong> : part)}</>;
}

function SourceList({ sources }: { sources?: AssistantAnswer['sources'] }) {
    if (!sources?.length) return null;
    return (
        <div className="mt-2 border-t border-border pt-2 text-xs">
            <p className="font-semibold">{copy.sourcesTitle}</p>
            <ul aria-label={copy.sourcesTitle} className="list-disc pl-4">
                {sources.map((source, index) => <li key={`${source.id}-${index}`}>{source.title}</li>)}
            </ul>
        </div>
    );
}
