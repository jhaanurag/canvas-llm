
'use client';

import React, { useCallback, useRef, useState, useEffect } from 'react';
import { Node, NodeRelation } from '@/types';
import { Textarea } from '@/components/ui/textarea';
import { GripVertical, X, Plus, Contrast } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { clsx } from 'clsx';
import { DEFAULT_GLOBAL_VISIBILITY, chromeClasses, describeVisibilityOverride, resolveVisibility, type GlobalVisibility } from '@/lib/visibility';

interface NoteNodeProps {
    node: Node;
    relation?: NodeRelation;
    // Every callback here is stable for the life of the canvas and takes the node id.
    onHoverChange: (id: string, hovered: boolean) => void;
    animationsEnabled?: boolean;
    // Drag ticks move the window in the DOM only. onDragEnd commits the final position to state once.
    onDragPreview: (id: string, x: number, y: number) => void;
    onDragEnd: (id: string, x: number, y: number) => void;
    onUpdateContent: (id: string, content: string) => void;
    onDelete: (id: string) => void;
    onMouseDown: (id: string) => void;

    effectsEnabled?: boolean;
    sharpEdges?: boolean;
    // Read at event time, so a zoom gesture does not re-render every window.
    getZoom: () => number;
    onAddToContext: (text: string, nodeId: string) => void;
    windowVisibility?: GlobalVisibility;
    onCycleVisibility: (id: string) => void;
}

const NoteNodeComponent = ({ node, relation, onHoverChange, animationsEnabled = true, onDragPreview, onDragEnd, onUpdateContent, onDelete, onMouseDown, effectsEnabled = false, sharpEdges = false, onAddToContext, getZoom, windowVisibility = DEFAULT_GLOBAL_VISIBILITY, onCycleVisibility }: NoteNodeProps) => {
    const updateContent = useCallback((content: string) => onUpdateContent(node.id, content), [node.id, onUpdateContent]);
    const [isDragging, setIsDragging] = useState(false);
    const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
    const dragPosRef = useRef<{ x: number; y: number } | null>(null);
    const [isHovered, setIsHovered] = useState(false);
    const [hasFocusWithin, setHasFocusWithin] = useState(false);
    const [contextFeedback, setContextFeedback] = useState(false);
    const showChrome = isHovered || hasFocusWithin || isDragging;
    const chrome = chromeClasses(resolveVisibility(windowVisibility, node.visibility), showChrome, effectsEnabled);
    const shellRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius)]';
    const outerRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius)]';
    const controlRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius-sm)]';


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
        if (!contextFeedback) return;
        const timer = window.setTimeout(() => setContextFeedback(false), 1800);
        return () => window.clearTimeout(timer);
    }, [contextFeedback]);

    // Removed auto-focus to allow typing in system prompt and notes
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

    return (
        <div
            data-node-id={node.id}
            className={clsx(
                "absolute pointer-events-auto",
                outerRadiusClass,
                isDragging && "select-none cursor-grabbing"
            )}
            style={{
                left: node.x,
                top: node.y,
                width: node.width,
                height: node.height,
                zIndex: isDragging ? 100 : 10,
                opacity: relation === 'dimmed' ? 0.55 : undefined,
                transition: animationsEnabled ? 'opacity 150ms ease-out' : undefined,
                outline: relation === 'related' ? '2px solid var(--node-accent)' : undefined,
                outlineOffset: relation === 'related' ? 3 : undefined,
            }}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            onPointerEnter={() => onHoverChange(node.id, true)}
            onPointerLeave={() => onHoverChange(node.id, false)}
            onFocus={() => setHasFocusWithin(true)}
            onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as HTMLElement | null)) setHasFocusWithin(false);
            }}
            onPointerDown={handlePointerDown}
        >
            <div className={clsx(
                "flex h-full flex-col overflow-hidden border",
                shellRadiusClass,
                chrome.shell
            )}>
                <div
                    className={clsx(
                        "drag-handle select-none flex h-9 shrink-0 cursor-grab items-center justify-between px-3 active:cursor-grabbing",
                        chrome.header
                    )}
                    style={{ touchAction: 'none' }}
                >
                    <div className="flex items-center gap-2">
                        <GripVertical size={14} className={clsx("text-muted-foreground", chrome.headerControls)} />
                        <span className={clsx("text-xs font-semibold uppercase tracking-wider", chrome.title)}>Note</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <div className={clsx("flex items-center gap-1.5", chrome.headerControls)}>
                            <Button
                                data-no-drag
                                size="icon"
                                variant="ghost"
                                className={clsx("h-7 w-7 p-0 hover:bg-[color:var(--node-accent-15)]", controlRadiusClass)}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onAddToContext(node.content || '', node.id);
                                    setContextFeedback(true);
                                }}
                                title="Add note to context"
                            >
                                <Plus size={16} />
                            </Button>
                            <Button
                                data-no-drag
                                size="icon"
                                variant="ghost"
                                className={clsx("h-7 w-7 p-0 hover:bg-[color:var(--node-accent-15)]", controlRadiusClass)}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onCycleVisibility(node.id);
                                }}
                                title={describeVisibilityOverride(node.visibility, windowVisibility)}
                            >
                                <Contrast size={16} style={node.visibility ? { color: 'var(--node-accent)' } : undefined} />
                            </Button>
                        </div>
                        <X data-no-drag size={16} className={clsx("cursor-pointer text-muted-foreground hover:text-destructive transition-colors", chrome.headerControls)} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onDelete(node.id); }} />
                    </div>
                </div>
                <Textarea
                    value={node.content}
                    onChange={(e) => updateContent(e.target.value)}
                    className="h-full w-full resize-none border-none bg-transparent px-4 py-3 text-sm leading-tight text-foreground placeholder:text-muted-foreground focus-visible:ring-0"
                    placeholder="Notes..."
                />
            </div>
            <div
                className={clsx(
                    "absolute left-4 z-0 border border-border/60 px-2.5 py-1 shadow-sm pointer-events-none",
                    contextFeedback ? "opacity-100 top-[calc(100%-4px)]" : "opacity-0 top-[calc(100%-16px)]",
                    chrome.backgroundOn ? "bg-card" : "bg-transparent",
                    sharpEdges ? "rounded-none" : "rounded-b-[var(--canvas-radius-sm)]"
                )}
            >
                <div className="flex items-center gap-1.5 opacity-80">
                    <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--node-accent)' }} />
                    <span className="text-[10px] font-medium tracking-wide text-foreground">Context added</span>
                </div>
            </div>
        </div>
    );
};

export const NoteNode = React.memo(NoteNodeComponent, (prev, next) => (
    prev.node === next.node &&
    prev.effectsEnabled === next.effectsEnabled &&
    prev.sharpEdges === next.sharpEdges &&
    prev.windowVisibility === next.windowVisibility &&
    prev.relation === next.relation &&
    prev.animationsEnabled === next.animationsEnabled
));

NoteNode.displayName = 'NoteNode';
