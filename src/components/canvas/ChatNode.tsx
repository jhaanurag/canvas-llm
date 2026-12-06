
'use client';

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import Image from 'next/image';
import { Node, Message, MemoryEntry, NodeRelation } from '@/types';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { streamChatResponse, PromptMode } from '@/lib/llm';
import { MarkdownMessage } from '@/components/canvas/MarkdownMessage';
import { v4 as uuidv4 } from 'uuid';
import { Send, Plus, X, GripVertical, Paperclip, Settings, Contrast, GitBranchPlus, Trash2, ChevronUp, ChevronDown, Brain, Scissors, PencilLine, Archive, LoaderCircle, Sparkles } from 'lucide-react';
import { clsx } from 'clsx';
import {
    DEFAULT_GLOBAL_VISIBILITY,
    chromeClasses,
    describeVisibilityOverride,
    resolveVisibility,
    type GlobalVisibility,
} from '@/lib/visibility';

// Protocol lines the orchestrator emits instead of a normal reply (see /api/llm prompt modes).
const MEMORY_REQUEST_PATTERN = /^\s*\(\(ask_memory:\s*([\s\S]+?)\s*\)\)\s*$/i;
const SPAWN_CHATS_PATTERN = /^\s*\(\(spawn_chats:\s*([\s\S]+?)\s*\)\)\s*$/i;

// Joined key so the memo comparator can compare breadcrumb entries by value.
const breadcrumbKey = (list?: { id: string; title: string }[]) => (
    list ? list.map((entry) => `${entry.id}\u0001${entry.title}`).join('\u0002') : ''
);

interface ChatNodeProps {
    node: Node;
    relation?: NodeRelation;
    // Every callback here is stable for the life of the canvas and takes the node id, so memoised windows never go stale.
    onHoverChange: (id: string, hovered: boolean) => void;
    // Ancestors root-first, as id + title. Only present when the node has a parent that exists.
    ancestors?: { id: string; title: string }[];
    onPanToNode?: (id: string) => void;
    // Drag ticks move the window in the DOM only. onDragEnd commits the final position to state once.
    onDragPreview: (id: string, x: number, y: number) => void;
    onDragEnd: (id: string, x: number, y: number) => void;
    onUpdateMessages: (id: string, messages: Message[]) => void;
    onUpdateTitle: (id: string, title: string) => void;
    onUpdateSystemPrompt: (id: string, prompt: string) => void;
    onUpdateMemoryEntries: (id: string, entries: MemoryEntry[]) => void;
    onDelete: (id: string) => void;
    onMouseDown: (id: string) => void;
    onAddToContext: (text: string, nodeId: string) => void;
    onBranchFromMessage: (nodeId: string, messageIndex: number) => void;
    onSpawnChats: (nodeId: string, specs: { title?: string; prompt: string }[]) => void;
    effectsEnabled?: boolean;
    sharpEdges?: boolean;
    animationsEnabled?: boolean;
    markdownEnabled?: boolean;
    // Read at event time, so a zoom gesture does not re-render every window.
    getZoom: () => number;
    windowVisibility?: GlobalVisibility;
    onCycleVisibility: (id: string) => void;
}

// Root › … › parent › (the current title follows in the header). With more than 3 levels the middle is shown as …
function BreadcrumbTrail({ ancestors, className, onPanToNode }: {
    ancestors: { id: string; title: string }[];
    className: string;
    onPanToNode?: (id: string) => void;
}) {
    const shown: ({ id: string; title: string } | null)[] = ancestors.length >= 3
        ? [ancestors[0], null, ancestors[ancestors.length - 1]]
        : ancestors;
    return (
        <nav
            aria-label="Parent windows"
            data-no-drag
            className={clsx("flex min-w-0 shrink items-center gap-1 overflow-hidden whitespace-nowrap text-[10px] font-medium", className)}
        >
            {shown.map((entry, index) => (
                entry === null ? (
                    <React.Fragment key={`gap-${index}`}>
                        <span className="shrink-0">…</span>
                        <span className="shrink-0">›</span>
                    </React.Fragment>
                ) : (
                    <React.Fragment key={entry.id}>
                        <button
                            type="button"
                            data-no-drag
                            title={entry.title}
                            className="max-w-[7rem] truncate bg-transparent p-0 cursor-pointer [font:inherit] text-[color:inherit] hover:text-[color:var(--node-accent)]"
                            onClick={(e) => {
                                e.stopPropagation();
                                onPanToNode?.(entry.id);
                            }}
                        >
                            {entry.title}
                        </button>
                        <span className="shrink-0">›</span>
                    </React.Fragment>
                )
            ))}
        </nav>
    );
}

const ChatNodeComponent = ({
    node,
    relation,
    onHoverChange,
    ancestors,
    onPanToNode,
    onDragPreview,
    onDragEnd,
    onUpdateMessages,
    onUpdateTitle,
    onUpdateSystemPrompt,
    onUpdateMemoryEntries,
    onDelete,
    onMouseDown,
    onAddToContext,
    onBranchFromMessage,
    onSpawnChats,
    effectsEnabled = false,
    sharpEdges = false,
    animationsEnabled = true,
    markdownEnabled = true,
    getZoom,
    windowVisibility = DEFAULT_GLOBAL_VISIBILITY,
    onCycleVisibility,
}: ChatNodeProps) => {
    // Bind the node id once, so the rest of this component can keep calling these by their short names.
    const nodeId = node.id;
    const updateMessages = useCallback((messages: Message[]) => onUpdateMessages(nodeId, messages), [nodeId, onUpdateMessages]);
    const updateTitle = useCallback((title: string) => onUpdateTitle(nodeId, title), [nodeId, onUpdateTitle]);
    const updateSystemPrompt = useCallback((prompt: string) => onUpdateSystemPrompt(nodeId, prompt), [nodeId, onUpdateSystemPrompt]);
    const updateMemoryEntries = useCallback((entries: MemoryEntry[]) => onUpdateMemoryEntries(nodeId, entries), [nodeId, onUpdateMemoryEntries]);
    const shellRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius)]';
    const outerRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius)]';
    const headerButtonRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius-xs)]';
    const controlRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius-sm)]';
    // User text stays plain (line breaks preserved). Model replies, compressed and memory-response messages render Markdown when enabled.
    const shouldRenderMarkdown = (msg: Message) => markdownEnabled && msg.role !== 'user' && msg.kind !== 'memory-request';


    const [input, setInput] = useState(node.initialPrompt || '');
    // Only autofocus freshly created chats; restored chats grabbing focus on load
    // would force full chrome (focus-within) and defeat the at-rest visibility mode.
    const [shouldAutoFocus] = useState(() => Date.now() - (node.createdAt ?? 0) < 2000);

    // Sync input with initialPrompt when it arrives (since it's set via setTimeout)
    useEffect(() => {
        const initialPrompt = node.initialPrompt;
        if (initialPrompt && input === '' && node.messages.length === 0) {
            setInput(initialPrompt);
            setTimeout(() => {
                if (inputRef.current) {
                    if (shouldAutoFocus && !node.autoSend) inputRef.current.focus({ preventScroll: true });
                    const end = initialPrompt.length;
                    inputRef.current.setSelectionRange(end, end);
                }
            }, 10);
        }
    }, [input, node.initialPrompt, node.messages.length, node.autoSend, shouldAutoFocus]);

    // Focus a freshly created chat without scrolling the canvas. Spawned chats (autoSend) never take focus.
    useEffect(() => {
        if (shouldAutoFocus && !node.autoSend) inputRef.current?.focus({ preventScroll: true });
    }, [shouldAutoFocus, node.autoSend]);
    const [isDragging, setIsDragging] = useState(false);
    const [activePanel, setActivePanel] = useState<'chat' | 'system' | 'memory'>('chat');
    const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
    const dragPosRef = useRef<{ x: number; y: number } | null>(null);
    const [isHovered, setIsHovered] = useState(false);
    const [hasFocusWithin, setHasFocusWithin] = useState(false);
    const [attachedFiles, setAttachedFiles] = useState<{ data: string; mimeType: string; name: string }[]>(node.initialAttachments || []);

    useEffect(() => {
        if (node.initialAttachments && attachedFiles.length === 0 && node.messages.length === 0) {
            setAttachedFiles(node.initialAttachments);
        }
    }, [attachedFiles.length, node.initialAttachments, node.messages.length]);
    const [systemPrompt, setSystemPrompt] = useState(node.systemPrompt || 'You are a helpful AI assistant. Do not reveal the internal workings to the user.');
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const [title, setTitle] = useState(node.title || '');
    // Follow external title updates (e.g. spawned chats patched after mount) unless the user is editing.
    useEffect(() => {
        if (!isEditingTitle) setTitle(node.title || '');
    }, [node.title, isEditingTitle]);
    const [contextFeedback, setContextFeedback] = useState<string | null>(null);
    const [messageMenu, setMessageMenu] = useState<{ index: number; x: number; y: number } | null>(null);
    const [editingMessageIndex, setEditingMessageIndex] = useState<number | null>(null);
    const [editingValue, setEditingValue] = useState('');
    const [isCompressing, setIsCompressing] = useState<number | null>(null);
    const [isSending, setIsSending] = useState(false);
    const [memoryDraft, setMemoryDraft] = useState('');
    const [memoryWorkflow, setMemoryWorkflow] = useState<{
        phase: 'asking' | 'understanding' | 'complete' | 'error';
        detail?: string;
    } | null>(null);
    const [assistantActivity, setAssistantActivity] = useState<string | null>(null);
    const [isNodeEntered, setIsNodeEntered] = useState(() => !animationsEnabled || Date.now() - (node.createdAt ?? 0) > 1200);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const nodeShellRef = useRef<HTMLDivElement>(null);
    const messageMenuRef = useRef<HTMLDivElement>(null);

    const messagesViewportRef = useRef<HTMLDivElement>(null);
    // Hover, focus-within, drag, title editing and sending show full chrome in every mode.
    const showChrome = isHovered || hasFocusWithin || isDragging || isEditingTitle || isSending;
    const hasDraft = input.length > 0 || attachedFiles.length > 0;
    const restVisibility = resolveVisibility(windowVisibility, node.visibility);
    // A draft keeps the input bar visible at rest so typed text is never hidden.
    const chrome = chromeClasses(
        hasDraft ? { ...restVisibility, inputBar: 'on' } : restVisibility,
        showChrome,
        effectsEnabled,
    );
    const hasInitialImageContext = Boolean(node.initialAttachments?.some((file) => file.mimeType.startsWith('image/')));
    const memoryEntries = useMemo(() => node.memoryEntries ?? [], [node.memoryEntries]);
    const activeStatusLabel = memoryWorkflow?.detail ?? assistantActivity;

    useEffect(() => {
        const viewport = messagesViewportRef.current;
        if (!viewport) return;
        requestAnimationFrame(() => {
            viewport.scrollTop = viewport.scrollHeight;
        });
    }, [node.messages]);

    useEffect(() => {
        if (!animationsEnabled) {
            setIsNodeEntered(true);
            return;
        }
        if (Date.now() - (node.createdAt ?? 0) > 1200) {
            setIsNodeEntered(true);
            return;
        }
        const frame = requestAnimationFrame(() => setIsNodeEntered(true));
        return () => cancelAnimationFrame(frame);
    }, [animationsEnabled, node.createdAt]);

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        const target = e.target as HTMLElement;
        const isDragHandle = Boolean(target.closest('.drag-handle') && !target.closest('[data-no-drag]'));
        if (isDragHandle) {
            onMouseDown(node.id);
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            setIsDragging(true);
            // Pointer positions are divided by zoom so drag deltas are in world units (the viewport offset cancels out).
            setDragStart({ x: e.clientX / getZoom() - node.x, y: e.clientY / getZoom() - node.y });
            e.stopPropagation();
        }
    };

    useEffect(() => {
        const handlePointerMove = (e: PointerEvent) => {
            if (isDragging) {
                const pos = { x: e.clientX / getZoom() - dragStart.x, y: e.clientY / getZoom() - dragStart.y };
                dragPosRef.current = pos;
                onDragPreview(node.id, pos.x, pos.y);
            }
        };
        const handlePointerUp = () => {
            setIsDragging(false);
            // Commit once, at the final spot. Nothing is committed if the pointer never moved.
            const pos = dragPosRef.current;
            dragPosRef.current = null;
            if (pos) onDragEnd(node.id, pos.x, pos.y);
        };

        if (isDragging) {
            window.addEventListener('pointermove', handlePointerMove);
            window.addEventListener('pointerup', handlePointerUp);
            window.addEventListener('pointercancel', handlePointerUp);
        }
        return () => {
            window.removeEventListener('pointermove', handlePointerMove);
            window.removeEventListener('pointerup', handlePointerUp);
            window.removeEventListener('pointercancel', handlePointerUp);
        };
    }, [isDragging, dragStart, node.id, onDragPreview, onDragEnd, getZoom]);

    const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files;
        if (!files) return;
        Array.from(files).forEach(file => {
            const reader = new FileReader();
            reader.onload = (rev) => {
                setAttachedFiles(prev => [...prev, {
                    data: rev.target?.result as string,
                    mimeType: file.type,
                    name: file.name
                }]);
            };
            reader.readAsDataURL(file);
        });
    };

    const collectStreamText = useCallback(async (
        prompt: string,
        history: { role: 'user' | 'assistant'; text: string }[] = [],
        files: { data: string; mimeType: string }[] = [],
        promptOverride?: string,
        promptMode?: PromptMode,
        markdown?: boolean
    ) => {
        let text = '';
        const stream = streamChatResponse(prompt, history, files, promptOverride ?? systemPrompt, promptMode, markdown);
        for await (const chunk of stream) {
            text += chunk;
        }
        return text;
    }, [systemPrompt]);

    const buildVisibleHistory = useCallback((messages: Message[]): { role: 'user' | 'assistant'; text: string }[] => (
        messages
            .filter((message) => !message.hiddenFromModel)
            .map((message) => ({
                role: message.role === 'user' ? 'user' : 'assistant',
                text: message.kind === 'memory-response'
                    ? `Memory subagent: ${message.text}`
                    : message.text,
            }))
    ), []);

    const buildMemoryBankText = useCallback(() => (
        memoryEntries
            .map((entry, index) => `Memory ${index + 1}:\n${entry.text}`)
            .join('\n\n---\n\n')
    ), [memoryEntries]);

    useEffect(() => {
        setMemoryDraft(buildMemoryBankText());
    }, [buildMemoryBankText]);

    useEffect(() => {
        if (!memoryWorkflow) return;
        if (memoryWorkflow.phase === 'asking' || memoryWorkflow.phase === 'understanding') return;
        const timer = window.setTimeout(() => setMemoryWorkflow(null), memoryWorkflow.phase === 'complete' ? 1100 : 1800);
        return () => window.clearTimeout(timer);
    }, [memoryWorkflow]);

    const saveMemoryDraft = useCallback((nextDraft: string) => {
        setMemoryDraft(nextDraft);
        const sections = nextDraft
            .split(/\n{2,}(?:---|={3,})\n{2,}/)
            .map((section) => section.trim())
            .filter(Boolean);
        updateMemoryEntries(sections.map((section, index) => ({
            id: memoryEntries[index]?.id ?? uuidv4(),
            text: section.replace(/^Memory\s+\d+:\s*/i, '').trim(),
            sourceText: memoryEntries[index]?.sourceText,
            createdAt: memoryEntries[index]?.createdAt ?? Date.now(),
        })));
    }, [memoryEntries, updateMemoryEntries]);

    const shouldForceMemoryLookup = useCallback((text: string) => (
        /\b(memory|subagent|offload|offloaded|stored|store|remember|context)\b/i.test(text)
    ), []);

    const parseSpawnSpecs = useCallback((rawSpec: string) => {
        try {
            const parsed = JSON.parse(rawSpec) as { title?: string; prompt?: string }[];
            if (!Array.isArray(parsed)) return [];
            return parsed
                .filter((entry) => typeof entry?.prompt === 'string' && entry.prompt.trim())
                .map((entry) => ({
                    title: typeof entry.title === 'string' ? entry.title.trim() : undefined,
                    prompt: entry.prompt!.trim(),
                }));
        } catch (error) {
            console.error('Failed to parse spawn chat specs:', error);
            return [];
        }
    }, []);

    const startEditingMessage = useCallback((index: number) => {
        const message = node.messages[index];
        if (!message) return;
        setEditingMessageIndex(index);
        setEditingValue(message.text);
        setMessageMenu(null);
    }, [node.messages]);

    const saveEditedMessage = useCallback(() => {
        if (editingMessageIndex === null) return;
        const nextValue = editingValue.trim();
        if (!nextValue) return;
        updateMessages(node.messages.map((message, index) => (
            index === editingMessageIndex
                ? {
                    ...message,
                    text: nextValue,
                    sourceText: message.sourceText ?? message.text,
                    kind: message.kind === 'memory-response' ? 'memory-response' : 'compressed',
                }
                : message
        )));
        setEditingMessageIndex(null);
        setEditingValue('');
    }, [editingMessageIndex, editingValue, node.messages, updateMessages]);

    const compressMessage = useCallback(async (index: number) => {
        const targetMessage = node.messages[index];
        if (!targetMessage || isCompressing !== null) return;
        setMessageMenu(null);
        setIsCompressing(index);
        try {
            const compressedText = await collectStreamText(
                `Compress the following message for future context retention. Keep the most important facts, constraints, filenames, decisions, and unresolved questions. Return only the compressed text.\n\nMessage:\n${targetMessage.text}`,
                [],
                [],
                'You are a terse memory compressor. Produce a compact but information-dense summary without commentary.',
                undefined,
                false
            );
            updateMessages(node.messages.map((message, messageIndex) => (
                messageIndex === index
                    ? {
                        ...message,
                        text: compressedText.trim() || message.text,
                        sourceText: message.sourceText ?? message.text,
                        kind: 'compressed',
                    }
                    : message
            )));
        } catch (error) {
            console.error('Compression error:', error);
        } finally {
            setIsCompressing(null);
        }
    }, [collectStreamText, isCompressing, node.messages, updateMessages]);

    const offloadMessage = useCallback((index: number) => {
        const targetMessage = node.messages[index];
        if (!targetMessage) return;
        updateMemoryEntries([
            ...memoryEntries,
            {
                id: uuidv4(),
                text: targetMessage.text,
                sourceText: targetMessage.sourceText,
                createdAt: Date.now(),
            }
        ]);
        updateMessages(node.messages.filter((_, messageIndex) => messageIndex !== index));
        setMessageMenu(null);
    }, [memoryEntries, node.messages, updateMemoryEntries, updateMessages]);

    const sendMessage = useCallback(async (overridePrompt?: string) => {
        const text = overridePrompt || input;
        if (!text.trim() && attachedFiles.length === 0) return;
        if (isSending) return;

        const userMsg: Message = {
            id: uuidv4(),
            role: 'user',
            text: overridePrompt || input, // Show clean input to user
            timestamp: Date.now(),
            attachments: [...attachedFiles]
        };

        const newMessages = [...node.messages, userMsg];
        const assistantMsgId = uuidv4();
        const assistantMsg: Message = {
            id: assistantMsgId,
            role: 'model',
            text: '',
            timestamp: Date.now(),
        };
        updateMessages([...newMessages, assistantMsg]);
        setInput('');
        const filesToSend = [...attachedFiles];
        setAttachedFiles([]);
        setIsSending(true);
        setMemoryWorkflow(null);
        setAssistantActivity('Agent thinking');
        try {
            const history: { role: 'user' | 'assistant'; text: string }[] = buildVisibleHistory(node.messages);
            const hasMemory = memoryEntries.length > 0;
            let orchestratorResponse = '';
            const forcedMemoryLookup = hasMemory && shouldForceMemoryLookup(text);

            if (hasMemory && !forcedMemoryLookup) {
                orchestratorResponse = await collectStreamText(
                    text,
                    history,
                    filesToSend,
                    systemPrompt,
                    'router-spawn',
                    markdownEnabled
                );
            } else if (!hasMemory) {
                orchestratorResponse = await collectStreamText(
                    text,
                    history,
                    filesToSend,
                    systemPrompt,
                    'spawn-only',
                    markdownEnabled
                );
            }

            const spawnMatch = orchestratorResponse.match(SPAWN_CHATS_PATTERN);
            const spawnSpecs = spawnMatch ? parseSpawnSpecs(spawnMatch[1]) : [];
            if (spawnSpecs.length > 0) {
                setAssistantActivity('Opening deep-dive chats');
                onSpawnChats(node.id, spawnSpecs);
                updateMessages([...newMessages, {
                    ...assistantMsg,
                    text: `Opened ${spawnSpecs.length} deep-dive chat${spawnSpecs.length === 1 ? '' : 's'}.`,
                }]);
                setAssistantActivity(null);
                return;
            }

            const memoryMatch = hasMemory ? orchestratorResponse.match(MEMORY_REQUEST_PATTERN) : null;
            const memoryQuery = forcedMemoryLookup
                ? text.trim()
                : memoryMatch?.[1]?.trim() ?? '';
            const workingMessages = [...newMessages];

            if (hasMemory && memoryQuery) {
                setAssistantActivity(null);
                setMemoryWorkflow({
                    phase: 'asking',
                    detail: 'Asking memory subagent',
                });

                const memoryAnswer = await collectStreamText(
                    `Stored memory:\n${buildMemoryBankText()}\n\nQuestion:\n${memoryQuery}\n\nAnswer only from stored memory. If the user is asking what memory exists, list the stored memory clearly.`,
                    [],
                    [],
                    '',
                    'memory-subagent'
                );

                setMemoryWorkflow({
                    phase: 'understanding',
                    detail: 'Understanding response',
                });

                let assistantText = '';
                setAssistantActivity('Drafting final answer');

                const finalHistory: { role: 'user' | 'assistant'; text: string }[] = [
                    ...buildVisibleHistory(workingMessages),
                    {
                        role: 'assistant',
                        text: `Memory subagent: ${memoryAnswer.trim() || 'NOT_FOUND'}`,
                    }
                ];
                const finalStream = streamChatResponse(
                    text,
                    finalHistory,
                    filesToSend,
                    systemPrompt,
                    'post-memory',
                    markdownEnabled
                );
                // Tokens are batched per animation frame: one message update per frame instead of one per token.
                // Only this window re-renders, and the final flush always writes the complete text.
                const streamFrame: { id: number | null } = { id: null };
                const flushStreamText = () => {
                    streamFrame.id = null;
                    updateMessages([
                        ...workingMessages,
                        { ...assistantMsg, text: assistantText },
                    ]);
                };
                try {
                    for await (const chunk of finalStream) {
                        if (assistantText.length === 0) {
                            setAssistantActivity(null);
                        }
                        assistantText += chunk;
                        if (streamFrame.id === null) streamFrame.id = requestAnimationFrame(flushStreamText);
                    }
                } finally {
                    // On error, drop any queued frame so a partial reply cannot overwrite the error message.
                    if (streamFrame.id !== null) cancelAnimationFrame(streamFrame.id);
                }
                flushStreamText();
                setAssistantActivity(null);
                setMemoryWorkflow({
                    phase: 'complete',
                    detail: 'Memory sync complete',
                });
            } else {
                if (hasMemory) {
                    setAssistantActivity(null);
                    updateMessages([...workingMessages, { ...assistantMsg, text: orchestratorResponse }]);
                } else {
                    setAssistantActivity(null);
                    updateMessages([...workingMessages, { ...assistantMsg, text: orchestratorResponse }]);
                    setAssistantActivity(null);
                }
            }
        } catch (error) {
            console.error('Chat error:', error);
            setAssistantActivity(null);
            setMemoryWorkflow({
                phase: 'error',
                detail: 'Memory sync failed',
            });
            updateMessages([...newMessages, {
                ...assistantMsg,
                text: 'Error: Failed to get response.',
            }]);
        } finally {
            setAssistantActivity(null);
            setIsSending(false);
        }
    }, [attachedFiles, buildMemoryBankText, buildVisibleHistory, collectStreamText, input, isSending, markdownEnabled, memoryEntries.length, node.id, node.messages, onSpawnChats, parseSpawnSpecs, shouldForceMemoryLookup, systemPrompt, updateMessages]);

    useEffect(() => {
        if (node.autoSend && node.initialPrompt && node.messages.length === 0) {
            sendMessage(node.initialPrompt);
        }
    }, [node.autoSend, node.initialPrompt, node.messages.length, sendMessage]);

    useEffect(() => {
        if (!contextFeedback) return;
        const timer = window.setTimeout(() => setContextFeedback(null), 1800);
        return () => window.clearTimeout(timer);
    }, [contextFeedback]);

    useEffect(() => {
        if (!messageMenu) return;
        const closeMenu = (event: PointerEvent) => {
            const target = event.target as globalThis.Node | null;
            if (target && messageMenuRef.current?.contains(target)) return;
            setMessageMenu(null);
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setMessageMenu(null);
            }
        };
        document.addEventListener('pointerdown', closeMenu, true);
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('pointerdown', closeMenu, true);
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [messageMenu]);

    const deleteMessagesAbove = (index: number) => {
        updateMessages(node.messages.slice(index));
        setMessageMenu(null);
    };

    const deleteMessagesBelow = (index: number) => {
        updateMessages(node.messages.slice(0, index + 1));
        setMessageMenu(null);
    };

    const removeSingleMessage = (index: number) => {
        updateMessages(node.messages.filter((_, msgIndex) => msgIndex !== index));
        setMessageMenu(null);
    };

    const openMessageMenu = (index: number, clientX: number, clientY: number) => {
        const shell = nodeShellRef.current;
        if (!shell) return;
        const shellRect = shell.getBoundingClientRect();
        const zoom = getZoom();
        const menuWidth = 196;
        const menuHeight = 292;
        const padding = 12;
        // The menu is positioned in the node's unscaled local space, so convert screen pixels back by zoom.
        const localWidth = shellRect.width / zoom;
        const localHeight = shellRect.height / zoom;
        const localX = (clientX - shellRect.left) / zoom;
        const localY = (clientY - shellRect.top) / zoom;
        const nextX = Math.min(localX + 8, localWidth - menuWidth - padding);
        const nextY = Math.min(localY + 8, localHeight - menuHeight - padding);
        setMessageMenu({ index, x: Math.max(padding, nextX), y: Math.max(padding, nextY) });
    };

    return (
        <div
            ref={nodeShellRef}
            data-node-id={node.id}
            className={clsx(
                "absolute pointer-events-auto",
                outerRadiusClass,
                isDragging && "cursor-grabbing"
            )}
            style={{
                left: node.x,
                top: node.y,
                width: node.width,
                height: node.height,
                zIndex: isDragging ? 100 : 10,
                opacity: isNodeEntered ? (relation === 'dimmed' ? 0.55 : 1) : 0,
                transform: isNodeEntered ? 'scale(1)' : 'scale(0.92)',
                transition: animationsEnabled ? 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 150ms ease-out' : undefined,
                transformOrigin: '50% 50%',
                outline: relation === 'related' ? '2px solid var(--node-accent)' : undefined,
                outlineOffset: relation === 'related' ? 3 : undefined,
            }}
            onMouseEnter={() => {
                setIsHovered(true);
            }}
            onMouseLeave={() => {
                setIsHovered(false);
            }}
            onPointerEnter={() => onHoverChange(node.id, true)}
            onPointerLeave={() => onHoverChange(node.id, false)}
            onFocus={() => setHasFocusWithin(true)}
            onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as HTMLElement | null)) setHasFocusWithin(false);
            }}
            onPointerDown={handlePointerDown}
        >
            <Card
                className={clsx(
                    "flex relative z-10 h-full flex-col overflow-hidden border",
                    shellRadiusClass,
                    chrome.shell
                )}
                style={{ padding: 0, gap: 0 }}
            >
                <div
                    className={clsx(
                        "drag-handle select-none flex h-9 shrink-0 cursor-grab items-center justify-between px-3 active:cursor-grabbing",
                        chrome.header
                    )}
                    style={{ touchAction: 'none' }}
                >
                    <div className="flex min-w-0 items-center gap-2">
                        <GripVertical size={14} className={clsx("text-muted-foreground", chrome.headerControls)} />
                        {ancestors && ancestors.length > 0 && (
                            <BreadcrumbTrail
                                ancestors={ancestors}
                                className={chrome.breadcrumb}
                                onPanToNode={onPanToNode}
                            />
                        )}
                        {isEditingTitle ? (
                            <input
                                data-no-drag
                                type="text"
                                value={title}
                                onChange={(e) => setTitle(e.target.value)}
                                onBlur={() => {
                                    setIsEditingTitle(false);
                                    updateTitle(title);
                                }}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                        setIsEditingTitle(false);
                                        updateTitle(title);
                                    }
                                }}
                                className="w-24 border-none bg-transparent text-[10px] font-semibold uppercase tracking-[0.12em] text-foreground outline-none"
                                autoFocus
                                onClick={(e) => e.stopPropagation()}
                            />
                        ) : (
                            <span
                                data-no-drag
                                className={clsx(
                                    "cursor-pointer text-[10px] font-semibold uppercase tracking-[0.12em] hover:text-[color:var(--node-accent)]",
                                    chrome.title,
                                )}
                                style={{ color: isEditingTitle ? 'var(--node-accent)' : undefined }}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setIsEditingTitle(true);
                                }}
                            >
                                {title || 'Untitled'}
                            </span>
                        )}
                    </div>
                    <div className={clsx("flex items-center gap-1.5", chrome.headerControls)}>
                        <Button
                            data-no-drag
                            size="icon"
                            variant="ghost"
                            className={clsx("h-7 w-7 p-0 hover:bg-[color:var(--node-accent-15)]", headerButtonRadiusClass)}
                            onClick={(e) => {
                                e.stopPropagation();
                                const allText = node.messages.map((m: Message) => `${m.role}: ${m.text}`).join('\n\n').trim();
                                const contextText = allText || node.initialPrompt?.trim() || node.title?.trim() || 'Chat context';
                                onAddToContext(contextText, node.id);
                                setContextFeedback('Context added');
                            }} title="Add chat to context"
                        >
                            <Plus size={16} />
                        </Button>
                        {memoryEntries.length > 0 && (
                            <Button
                                data-no-drag
                                size="icon"
                                variant="ghost"
                                className={clsx("relative h-7 w-7 p-0 hover:bg-[color:var(--node-accent-15)]", headerButtonRadiusClass)}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setActivePanel((prev) => (prev === 'memory' ? 'chat' : 'memory'));
                                }}
                                title="Open memory subagent"
                            >
                                <Brain size={16} style={activePanel === 'memory' ? { color: 'var(--node-accent)' } : undefined} />
                                <span
                                    className="absolute -right-1 -top-1 inline-flex min-w-4 items-center justify-center px-1 text-[9px] font-semibold leading-4 text-primary-foreground"
                                    style={{ backgroundColor: 'var(--node-accent)', borderRadius: sharpEdges ? 0 : 999 }}
                                >
                                    {memoryEntries.length}
                                </span>
                            </Button>
                        )}
                        <Button
                            data-no-drag
                            size="icon"
                            variant="ghost"
                            className={clsx("h-7 w-7 p-0 hover:bg-[color:var(--node-accent-15)]", headerButtonRadiusClass)}
                            onClick={(e) => {
                                e.stopPropagation();
                                setActivePanel((prev) => (prev === 'system' ? 'chat' : 'system'));
                            }}
                        >
                            <Settings size={16} style={activePanel === 'system' ? { color: 'var(--node-accent)' } : undefined} />
                        </Button>
                        <Button
                            data-no-drag
                            size="icon"
                            variant="ghost"
                            className={clsx("h-7 w-7 p-0 hover:bg-[color:var(--node-accent-15)]", headerButtonRadiusClass)}
                            onClick={(e) => {
                                e.stopPropagation();
                                onCycleVisibility(node.id);
                            }}
                            title={describeVisibilityOverride(node.visibility, windowVisibility)}
                        >
                            <Contrast size={16} style={node.visibility ? { color: 'var(--node-accent)' } : undefined} />
                        </Button>
                        <X data-no-drag size={16} className="cursor-pointer text-muted-foreground hover:text-destructive transition-colors" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onDelete(node.id); }} />
                    </div>
                </div>

                <div className="flex-1 flex flex-col min-h-0 relative">
                    {node.sourceSelection && (
                        <div className={clsx(
                            "shrink-0 overflow-hidden text-ellipsis whitespace-nowrap p-2 text-[10px] italic font-medium",
                            showChrome ? "opacity-100" : "opacity-50",
                            chrome.header
                        )}>
                            <span style={{ color: 'var(--node-accent)' }}>
                                Origin: &quot;{node.sourceSelection}&quot;
                            </span>
                        </div>
                    )}

                    {activePanel === 'system' ? (
                        <div className="flex flex-1 flex-col overflow-hidden border-b border-border/60 bg-secondary/40 px-4 py-3">
                            <span className="mb-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-foreground">System Prompt</span>
                            <Textarea
                                className="flex-1 resize-none rounded-none border-none bg-transparent p-0 text-xs text-foreground focus-visible:ring-0"
                                value={systemPrompt}
                                onChange={(e) => {
                                    const newPrompt = e.target.value;
                                    setSystemPrompt(newPrompt);
                                    updateSystemPrompt(newPrompt);
                                }}
                                placeholder="Set the AI's behavior..."
                            />
                        </div>
                    ) : activePanel === 'memory' ? (
                        <div className="flex flex-1 flex-col overflow-hidden border-b border-border/60 bg-secondary/40 px-4 py-3">
                            <div className="mb-2 flex items-center justify-between">
                                <div>
                                    <span className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-foreground">Memory Subagent</span>
                                    <span className="text-[10px] text-muted-foreground">Editable raw context used by the memory subagent.</span>
                                </div>
                                <Brain size={15} style={{ color: 'var(--node-accent)' }} />
                            </div>
                            <Textarea
                                className="flex-1 resize-none rounded-none border-none bg-transparent p-0 text-xs text-foreground focus-visible:ring-0"
                                value={memoryDraft}
                                onChange={(e) => saveMemoryDraft(e.target.value)}
                                placeholder={`Memory 1:\nImportant offloaded context goes here.\n\n---\n\nMemory 2:\nAdd another memory block here.`}
                            />
                        </div>
                    ) : (
                        <div
                            ref={messagesViewportRef}
                            data-no-pan
                            className="hover-scroll-y flex-1 overflow-x-hidden overflow-y-auto bg-transparent"
                            onWheel={(e) => e.stopPropagation()}
                        >
                            <div className="space-y-3 px-4 py-3">
                                {node.messages.map((msg: Message, index: number) =>
                                    activeStatusLabel && msg.role === 'model' && !msg.text.trim() && index === node.messages.length - 1 ? (
                                        <div key={msg.id} className="flex w-full justify-start">
                                            <div
                                                className={clsx(
                                                    "memory-status-shell relative min-w-0 max-w-[94%] overflow-hidden border px-4 py-2 text-xs leading-tight font-medium text-foreground",
                                                    chrome.bubbleShadow,
                                                    chrome.bubble,
                                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-md)]",
                                                    memoryWorkflow?.phase === 'error' && "text-destructive"
                                                )}
                                                style={{
                                                    borderTopLeftRadius: sharpEdges ? 0 : 'var(--canvas-radius-md)',
                                                    borderTopRightRadius: sharpEdges ? 0 : 'var(--canvas-radius-md)',
                                                    borderBottomLeftRadius: sharpEdges ? 0 : '4px',
                                                    borderBottomRightRadius: sharpEdges ? 0 : 'var(--canvas-radius-md)',
                                                }}
                                            >
                                                <div className="memory-status-gradient absolute inset-0 opacity-90" />
                                                <div className="relative mb-1 text-[9px] font-semibold uppercase tracking-[0.14em] opacity-70">
                                                    {memoryWorkflow ? 'subagent sync' : 'assistant'}
                                                </div>
                                                <div className="relative flex items-center gap-2">
                                                    <Sparkles
                                                        size={12}
                                                        className={clsx(
                                                            "shrink-0 opacity-80",
                                                            animationsEnabled && (memoryWorkflow?.phase === 'asking' || !memoryWorkflow) && "animate-pulse"
                                                        )}
                                                    />
                                                    <span className={animationsEnabled ? "memory-status-text" : undefined}>
                                                        {activeStatusLabel}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    ) : (
                                        <div
                                            key={msg.id}
                                            className={clsx(
                                                "flex w-full",
                                                msg.role === 'user' ? "justify-end" : "justify-start"
                                            )}
                                        >
                                            <div
                                                onContextMenu={(e) => {
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                    openMessageMenu(index, e.clientX, e.clientY);
                                                }}
                                                className={clsx(
                                                    "min-w-0 max-w-[94%] select-text break-words px-4 py-2 text-xs leading-tight border font-medium",
                                                    msg.kind === 'memory-request' && "border-msg-memory-req-border bg-msg-memory-req-bg text-msg-memory-req-fg",
                                                    msg.kind === 'memory-response' && "border-msg-memory-res-border bg-msg-memory-res-bg text-msg-memory-res-fg",
                                                    msg.kind === 'compressed' && msg.role !== 'user' && "border-msg-compressed-border bg-msg-compressed-bg text-msg-compressed-fg",
                                                    msg.role === 'user'
                                                        ? chrome.bubbleUser
                                                        : (msg.kind
                                                            ? ""
                                                            : clsx(chrome.bubble, "text-foreground")),
                                                    chrome.bubbleShadow
                                                )}
                                                style={{
                                                    wordWrap: 'break-word',
                                                    overflowWrap: 'anywhere',
                                                    whiteSpace: shouldRenderMarkdown(msg) ? 'normal' : 'pre-wrap',
                                                    borderTopLeftRadius: sharpEdges ? 0 : 'var(--canvas-radius-md)',
                                                    borderTopRightRadius: sharpEdges ? 0 : 'var(--canvas-radius-md)',
                                                    borderBottomLeftRadius: sharpEdges ? 0 : msg.role === 'user' ? 'var(--canvas-radius-md)' : '4px',
                                                    borderBottomRightRadius: sharpEdges ? 0 : msg.role === 'user' ? '4px' : 'var(--canvas-radius-md)',
                                                    ...(msg.role === 'user' && chrome.bubblesOn ? { backgroundColor: 'var(--primary)', borderColor: 'var(--primary)', color: 'var(--primary-foreground)' } : {}),
                                                }}
                                            >
                                                {msg.kind && (
                                                    <div className="mb-1 text-[9px] font-semibold uppercase tracking-[0.14em] opacity-70">
                                                        {msg.kind === 'memory-request' ? 'main agent asked memory subagent' : msg.kind === 'memory-response' ? 'subagent' : 'compressed'}
                                                    </div>
                                                )}
                                                {msg.attachments && msg.attachments.length > 0 && (
                                                    <div className="flex flex-col gap-2 mb-2">
                                                        {msg.attachments.map((file, idx: number) => (
                                                            file.mimeType.startsWith('image/') ? (
                                                                <Image
                                                                    key={idx}
                                                                    src={file.data}
                                                                    alt={file.name}
                                                                    width={1200}
                                                                    height={1200}
                                                                    unoptimized
                                                                    sizes="(max-width: 768px) 100vw, 24rem"
                                                                    className={clsx("h-auto max-w-full border border-foreground/20", headerButtonRadiusClass)}
                                                                />
                                                            ) : (
                                                                <div key={idx} className={clsx("truncate bg-secondary/30 p-1 text-[10px] text-foreground", headerButtonRadiusClass)}>
                                                                    📎 {file.name}
                                                                </div>
                                                            )
                                                        ))}
                                                    </div>
                                                )}
                                                {msg.kind === 'memory-request'
                                                    ? 'main agent asked memory subagent'
                                                    : shouldRenderMarkdown(msg)
                                                        ? <MarkdownMessage text={msg.text} />
                                                        : msg.text}
                                            </div>
                                        </div>
                                    )
                                )}
                            </div>
                        </div>
                    )}
                </div>

                {attachedFiles.length > 0 && (
                    <div data-no-drag className="flex flex-wrap gap-1.5 border-t border-border/60 bg-card/80 px-3 pt-2.5">
                        {attachedFiles.map((file, idx) => (
                            <div
                                key={`${file.name}-${idx}`}
                                className={clsx(
                                    "group relative flex items-center gap-1.5 overflow-hidden border border-border/60 bg-background pr-1.5",
                                    controlRadiusClass
                                )}
                            >
                                {file.mimeType.startsWith('image/') ? (
                                    <Image
                                        src={file.data}
                                        alt={file.name}
                                        width={28}
                                        height={28}
                                        unoptimized
                                        className="h-7 w-7 shrink-0 object-cover"
                                    />
                                ) : (
                                    <span className="flex h-7 w-7 shrink-0 items-center justify-center text-sm">📎</span>
                                )}
                                <span className="max-w-20 truncate text-[10px] font-medium text-foreground">{file.name}</span>
                                <button
                                    type="button"
                                    onClick={() => setAttachedFiles(prev => prev.filter((_, i) => i !== idx))}
                                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-foreground/10 text-foreground hover:bg-foreground/25"
                                    aria-label={`Remove ${file.name}`}
                                >
                                    <X size={10} />
                                </button>
                            </div>
                        ))}
                    </div>
                )}
                <div className={clsx(
                    "relative flex shrink-0 gap-2 border-t bg-transparent px-3 py-2.5",
                    chrome.inputBar,
                    attachedFiles.length > 0 ? "border-transparent" : chrome.inputControl
                )}>
                    <input type="file" ref={fileInputRef} className="hidden" multiple onChange={handleFileUpload} />
                    <Button
                        size="icon"
                        variant="outline"
                        className={clsx(
                            "h-10 w-10 border p-0 bg-transparent hover:bg-[color:var(--node-accent)] hover:text-primary-foreground",
                            controlRadiusClass,
                            chrome.inputControl
                        )}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => fileInputRef.current?.click()}
                    >
                        <Paperclip size={18} />
                    </Button>
                    <Textarea
                        ref={inputRef}
                        rows={1}
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                sendMessage();
                            }
                        }}
                        placeholder="Ask AI..."
                        className={clsx(
                            "h-10 min-h-10 max-h-10 flex-1 resize-none overflow-hidden border bg-background px-3 py-2 text-sm leading-5 text-foreground focus-visible:ring-2",
                            controlRadiusClass,
                            chrome.inputControl
                        )}
                    />
                    <Button
                        onClick={() => sendMessage()}
                        variant="outline"
                        className={clsx(
                            "h-10 border bg-transparent px-4 hover:bg-[color:var(--node-accent)] hover:text-primary-foreground",
                            controlRadiusClass,
                            chrome.inputControl
                        )}
                    >
                        <Send size={18} />
                    </Button>
                </div>
            </Card>

            {editingMessageIndex !== null && (
                <div
                    data-no-drag
                    className={clsx(
                        "absolute inset-x-3 top-12 z-[2400] border border-foreground/20 bg-card p-3 shadow-[0_18px_42px_color-mix(in_oklab,var(--foreground)_16%,transparent)]",
                        sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                    )}
                    onPointerDown={(e) => e.stopPropagation()}
                >
                    <div className="mb-2 flex items-center justify-between">
                        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-foreground">Edit Raw Context</span>
                        <button
                            className="text-[10px] font-medium text-muted-foreground hover:text-foreground"
                            onClick={() => {
                                setEditingMessageIndex(null);
                                setEditingValue('');
                            }}
                        >
                            Cancel
                        </button>
                    </div>
                    <Textarea
                        value={editingValue}
                        onChange={(e) => setEditingValue(e.target.value)}
                        className={clsx(
                            "min-h-32 border bg-background text-xs text-foreground",
                            controlRadiusClass
                        )}
                    />
                    <div className="mt-3 flex justify-end gap-2">
                        <Button
                            variant="outline"
                            className={clsx("h-8 border bg-transparent px-3 text-[11px]", controlRadiusClass)}
                            onClick={saveEditedMessage}
                        >
                            Save Raw Edit
                        </Button>
                    </div>
                </div>
            )}

            {/* Context Attached Module */}
            <div
                className={clsx(
                    "absolute left-6 z-0 border border-foreground/20 px-3 py-1 shadow-sm pointer-events-none",
                    (contextFeedback || (node.hasInitialContext && node.messages.length === 0))
                        ? "opacity-100 top-[calc(100%-4px)]"
                        : "opacity-0 top-[calc(100%-16px)] pointer-events-none",
                    chrome.backgroundOn ? "bg-background" : "bg-transparent",
                    sharpEdges ? "rounded-none" : "rounded-b-[var(--canvas-radius-sm)]"
                )}
            >
                <div className="flex items-center space-x-1.5 opacity-80">
                    <span 
                        className="inline-block w-1.5 h-1.5 rounded-full" 
                        style={{ backgroundColor: 'var(--node-accent)' }} 
                    />
                    <span className="text-[10px] font-medium tracking-wide text-foreground">
                        {contextFeedback ?? (hasInitialImageContext ? 'Context + Image added' : 'Context added')}
                    </span>
                </div>
            </div>
            {messageMenu && (
                <div
                    ref={messageMenuRef}
                    data-no-drag
                    className={clsx(
                        "absolute z-[2500] min-w-48 border border-border/60 bg-card p-1.5 shadow-[0_10px_24px_color-mix(in_oklab,var(--foreground)_16%,transparent)] backdrop-blur-sm",
                        sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                    )}
                    style={{ left: messageMenu.x, top: messageMenu.y }}
                    onPointerDown={(e) => e.stopPropagation()}
                >
                    <button
                        className={clsx(
                            "mb-1 flex h-8 w-full items-center justify-start gap-2 border border-transparent bg-transparent px-2 text-[11px] font-semibold text-foreground hover:bg-muted",
                            sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]"
                        )}
                        onClick={() => {
                            onBranchFromMessage(node.id, messageMenu.index);
                            setMessageMenu(null);
                        }}
                    >
                        <GitBranchPlus size={13} />
                        Branch
                    </button>
                    <button
                        className={clsx(
                            "flex h-8 w-full items-center justify-start gap-2 px-2 text-[11px] font-medium text-foreground hover:bg-muted",
                            sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]"
                        )}
                        onClick={() => {
                            void compressMessage(messageMenu.index);
                        }}
                    >
                        {isCompressing === messageMenu.index ? <LoaderCircle size={13} className="animate-spin" /> : <Scissors size={13} />}
                        Compress
                    </button>
                    <button
                        className={clsx(
                            "flex h-8 w-full items-center justify-start gap-2 px-2 text-[11px] font-medium text-foreground hover:bg-muted",
                            sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]"
                        )}
                        onClick={() => startEditingMessage(messageMenu.index)}
                    >
                        <PencilLine size={13} />
                        Edit Raw
                    </button>
                    <button
                        className={clsx(
                            "flex h-8 w-full items-center justify-start gap-2 px-2 text-[11px] font-medium text-foreground hover:bg-muted",
                            sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]"
                        )}
                        onClick={() => offloadMessage(messageMenu.index)}
                    >
                        <Archive size={13} />
                        Offload
                    </button>
                    <div className="my-1 h-px bg-foreground/10" />
                    <button
                        className={clsx(
                            "flex h-8 w-full items-center justify-start gap-2 px-2 text-[11px] font-medium text-foreground hover:bg-muted",
                            sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]"
                        )}
                        onClick={() => deleteMessagesAbove(messageMenu.index)}
                    >
                        <ChevronUp size={13} />
                        Delete Above
                    </button>
                    <button
                        className={clsx(
                            "flex h-8 w-full items-center justify-start gap-2 px-2 text-[11px] font-medium text-foreground hover:bg-muted",
                            sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]"
                        )}
                        onClick={() => deleteMessagesBelow(messageMenu.index)}
                    >
                        <ChevronDown size={13} />
                        Delete Below
                    </button>
                    <button
                        className={clsx(
                            "mt-1 flex h-8 w-full items-center justify-start gap-2 px-2 text-[11px] font-medium text-destructive hover:bg-destructive/10",
                            sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]"
                        )}
                        onClick={() => removeSingleMessage(messageMenu.index)}
                    >
                        <Trash2 size={13} />
                        Delete This
                    </button>
                </div>
            )}
        </div>
    );
};

export const ChatNode = React.memo(ChatNodeComponent, (prev, next) => (
    prev.node === next.node &&
    prev.node.title === next.node.title &&
    prev.effectsEnabled === next.effectsEnabled &&
    prev.sharpEdges === next.sharpEdges &&
    prev.markdownEnabled === next.markdownEnabled &&
    prev.animationsEnabled === next.animationsEnabled &&
    prev.windowVisibility === next.windowVisibility &&
    prev.relation === next.relation &&
    breadcrumbKey(prev.ancestors) === breadcrumbKey(next.ancestors)
));
