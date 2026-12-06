
'use client';

import React, { useRef, useState, useEffect } from 'react';
import { Node, NodeRelation } from '@/types';
import { GripVertical, X, Eraser, Pencil, CheckSquare, Contrast } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { clsx } from 'clsx';
import { DEFAULT_GLOBAL_VISIBILITY, chromeClasses, describeVisibilityOverride, resolveVisibility, type GlobalVisibility } from '@/lib/visibility';

interface DrawingNodeProps {
    node: Node;
    relation?: NodeRelation;
    // Every callback here is stable for the life of the canvas and takes the node id.
    onHoverChange: (id: string, hovered: boolean) => void;
    animationsEnabled?: boolean;
    // Drag ticks move the window in the DOM only. onDragEnd commits the final position to state once.
    onDragPreview: (id: string, x: number, y: number) => void;
    onDragEnd: (id: string, x: number, y: number) => void;
    onDelete: (id: string) => void;
    onMouseDown: (id: string) => void;
    effectsEnabled?: boolean;
    sharpEdges?: boolean;
    // Read at event time, so a zoom gesture does not re-render every window.
    getZoom: () => number;
    onAddToContext?: (text: string, sourceNodeId: string, image?: string) => void;
    windowVisibility?: GlobalVisibility;
    onCycleVisibility: (id: string) => void;
}

// Theme colour for canvas drawing. Canvas can't read var(), so the computed custom property is used.
const readThemeVar = (el: HTMLElement, name: string) => getComputedStyle(el).getPropertyValue(name).trim();

const DrawingNodeComponent = ({ node, relation, onHoverChange, animationsEnabled = true, onDragPreview, onDragEnd, onDelete, onMouseDown, effectsEnabled = false, sharpEdges = false, onAddToContext, getZoom, windowVisibility = DEFAULT_GLOBAL_VISIBILITY, onCycleVisibility }: DrawingNodeProps) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [isDrawing, setIsDrawing] = useState(false);
    const [isDragging, setIsDragging] = useState(false);
    const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
    const dragPosRef = useRef<{ x: number; y: number } | null>(null);
    const [isHovered, setIsHovered] = useState(false);
    const [hasFocusWithin, setHasFocusWithin] = useState(false);
    const [tool, setTool] = useState<'pen' | 'eraser'>('pen');
    const [contextFeedback, setContextFeedback] = useState(false);
    const showChrome = isHovered || hasFocusWithin || isDragging || isDrawing;
    // The ink is content, so it is never hidden. Only the surface and header follow the visibility setting.
    const chrome = chromeClasses(resolveVisibility(windowVisibility, node.visibility), showChrome, effectsEnabled);

    const shellRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius)]';
    const outerRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius)]';
    const controlRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius-sm)]';

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 2;
    }, []);

    useEffect(() => {
        if (!contextFeedback) return;
        const timer = window.setTimeout(() => setContextFeedback(false), 1800);
        return () => window.clearTimeout(timer);
    }, [contextFeedback]);

    // Maps a pointer position to canvas pixel coordinates. getBoundingClientRect() already includes the
    // ancestor zoom scale, so canvas.width / rect.width converts screen pixels to bitmap pixels at any zoom.
    const toCanvasPoint = (canvas: HTMLCanvasElement, clientX: number, clientY: number) => {
        const rect = canvas.getBoundingClientRect();
        const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
        const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
        return {
            x: (clientX - rect.left) * scaleX,
            y: (clientY - rect.top) * scaleY,
        };
    };

    const startDrawing = (e: React.PointerEvent<HTMLCanvasElement>) => {
        onMouseDown(node.id);
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setIsDrawing(true);
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const point = toCanvasPoint(canvas, e.clientX, e.clientY);
        // Ink follows the theme's foreground so it stays legible on the card surface in dark mode.
        const ink = readThemeVar(canvas, '--foreground');
        if (ink) ctx.strokeStyle = ink;
        ctx.beginPath();
        ctx.moveTo(point.x, point.y);
    };

    const draw = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (!isDrawing) return;
        e.stopPropagation();
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const point = toCanvasPoint(canvas, e.clientX, e.clientY);

        ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
        ctx.lineWidth = tool === 'pen' ? 2 : 20;

        ctx.lineTo(point.x, point.y);
        ctx.stroke();
    };

    const stopDrawing = (e?: React.PointerEvent<HTMLCanvasElement>) => {
        if (e) {
            e.stopPropagation();
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
            }
        }
        setIsDrawing(false);
    };

    const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
        if ((e.target as HTMLElement).closest('[data-no-drag]')) {
            return;
        }
        onMouseDown(node.id);
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        setIsDragging(true);
        // Pointer positions are divided by zoom so drag deltas are in world units (the viewport offset cancels out).
        setDragStart({ x: e.clientX / getZoom() - node.x, y: e.clientY / getZoom() - node.y });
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
        >
            <div className={clsx(
                "flex h-full flex-col overflow-hidden border",
                shellRadiusClass,
                chrome.shell
            )}>
                <div
                    className={clsx(
                        "drag-handle flex h-9 shrink-0 cursor-grab items-center justify-between px-3 active:cursor-grabbing",
                        chrome.header
                    )}
                    onPointerDown={handleDragStart}
                    style={{ touchAction: 'none' }}
                >
                    <div className="flex items-center gap-1">
                        <GripVertical size={14} className={clsx("text-muted-foreground", chrome.headerControls)} />
                        <span className={clsx("ml-1 text-[10px] font-semibold uppercase tracking-[0.12em]", chrome.title)}>Drawing</span>
                        <div className={clsx("ml-1 flex gap-1 overflow-hidden", chrome.headerControls)}>
                            <Button data-no-drag size="icon" variant="ghost" className={clsx("h-7 w-7 p-0 hover:bg-[color:var(--node-accent-15)]", controlRadiusClass)} onClick={() => setTool('pen')}>
                                <Pencil size={12} style={tool === 'pen' ? { color: 'var(--node-accent)' } : undefined} />
                            </Button>
                            <Button data-no-drag size="icon" variant="ghost" className={clsx("h-7 w-7 p-0 hover:bg-[color:var(--node-accent-15)]", controlRadiusClass)} onClick={() => setTool('eraser')}>
                                <Eraser size={12} style={tool === 'eraser' ? { color: 'var(--node-accent)' } : undefined} />
                            </Button>
                            {onAddToContext && (
                                <Button data-no-drag size="icon" variant="ghost" className={clsx("h-7 w-7 p-0 hover:bg-[color:var(--node-accent-15)]", controlRadiusClass)} title="Add to Context" onClick={() => {
                                    const canvas = canvasRef.current;
                                    if(canvas) {
                                         // Create a scaled-down temporary canvas to reduce size/resolution
                                         const scaleFactor = 0.5; // Reduce resolution by half
                                         const tempCanvas = document.createElement('canvas');
                                         tempCanvas.width = canvas.width * scaleFactor;
                                         tempCanvas.height = canvas.height * scaleFactor;
                                         const ctx = tempCanvas.getContext('2d');
                                         if (ctx) {
                                             // Export on the card colour so the light ink from dark mode stays visible.
                                             ctx.fillStyle = readThemeVar(canvas, '--card') || '#FFFFFF';
                                             ctx.fillRect(0, 0, tempCanvas.width, tempCanvas.height);
                                             ctx.drawImage(canvas, 0, 0, tempCanvas.width, tempCanvas.height);
                                            
                                             // For now, continue sending as base64 string for GenAI compatibility
                                             // but compress using jpeg at reduced quality
                                             onAddToContext("Drawing", node.id, tempCanvas.toDataURL('image/jpeg', 0.8));
                                             setContextFeedback(true);
                                         }
                                    }
                                }}>
                                    <CheckSquare size={12} />
                                </Button>
                            )}
                        </div>
                    </div>
                    <div className={clsx("flex items-center gap-1", chrome.headerControls)}>
                        <Button
                            data-no-drag
                            size="icon"
                            variant="ghost"
                            className={clsx("h-7 w-7 p-0 hover:bg-[color:var(--node-accent-15)]", controlRadiusClass)}
                            onClick={() => onCycleVisibility(node.id)}
                            title={describeVisibilityOverride(node.visibility, windowVisibility)}
                        >
                            <Contrast size={14} style={node.visibility ? { color: 'var(--node-accent)' } : undefined} />
                        </Button>
                        <X data-no-drag size={14} className="cursor-pointer text-muted-foreground hover:text-destructive transition-colors" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onDelete(node.id); }} />
                    </div>
                </div>
                <canvas
                    ref={canvasRef}
                    width={node.width}
                    height={node.height - 40}
                    onPointerDown={startDrawing}
                    onPointerMove={draw}
                    onPointerUp={stopDrawing}
                    onPointerCancel={stopDrawing}
                    className={clsx(
                        "block cursor-crosshair",
                        chrome.backgroundOn ? "bg-card" : "bg-transparent"
                    )}
                    style={{
                        touchAction: 'none',
                        borderBottomLeftRadius: sharpEdges ? 0 : 'var(--canvas-radius)',
                        borderBottomRightRadius: sharpEdges ? 0 : 'var(--canvas-radius)'
                    }}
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
                    <span className="text-[10px] font-medium tracking-wide text-foreground">Image added</span>
                </div>
            </div>
        </div>
    );
};

export const DrawingNode = React.memo(DrawingNodeComponent, (prev, next) => (
    prev.node === next.node &&
    prev.effectsEnabled === next.effectsEnabled &&
    prev.sharpEdges === next.sharpEdges &&
    prev.windowVisibility === next.windowVisibility &&
    prev.relation === next.relation &&
    prev.animationsEnabled === next.animationsEnabled
));
