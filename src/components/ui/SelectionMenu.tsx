'use client';

import React from 'react';
import { Button } from '@/components/ui/button';
import { Plus, Search, X } from 'lucide-react';
import { clsx } from 'clsx';

interface SelectionMenuProps {
    x: number;
    y: number;
    isBeautifulUI?: boolean;
    sharpEdges?: boolean;
    accentColor?: string;
    onExpand: () => void;
    onAddToContext: () => void;
    onClose: () => void;
}

export const SelectionMenu = ({ x, y, isBeautifulUI = false, sharpEdges = false, accentColor, onExpand, onAddToContext, onClose }: SelectionMenuProps) => {
    const shellRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-xl';
    const controlRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-lg';

    // Inherit the theme's --node-accent* from :root unless explicitly overridden.
    const cssVars = (accentColor ? {
        '--node-accent': accentColor,
        '--node-accent-15': `${accentColor}26`,
        '--node-accent-70': `${accentColor}b3`
    } : {}) as React.CSSProperties;

    return (
        <div
            data-selection-menu="true"
            className={clsx(
                "fixed z-[9999] flex items-center gap-1.5 border border-border bg-card/95 backdrop-blur-sm px-1.5 py-1.5 shadow-lg",
                shellRadiusClass
            )}
            style={{ left: x, top: y, ...cssVars }}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
        >
            <Button
                size="sm"
                variant="ghost"
                className={clsx("h-8 border border-border/80 bg-background/80 px-3 text-xs font-semibold uppercase tracking-wider text-foreground hover:bg-[color:var(--node-accent)] hover:text-primary-foreground transition-colors", controlRadiusClass)}
                onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                onClick={onExpand}
            >
                <Search size={14} className="mr-1.5" />
                Expand
            </Button>
            <Button
                size="sm"
                variant="ghost"
                className={clsx("h-8 border border-border/80 bg-background/80 px-2.5 text-xs font-semibold text-foreground hover:bg-[color:var(--node-accent)] hover:text-primary-foreground transition-colors", controlRadiusClass)}
                onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                onClick={onAddToContext}
                title="Add to Context"
            >
                <Plus size={16} />
            </Button>
            <Button
                size="sm"
                variant="ghost"
                className={clsx("h-8 border border-destructive/30 px-2 text-xs font-semibold text-destructive hover:bg-destructive/10 transition-colors", controlRadiusClass)}
                onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                onClick={onClose}
                title="Close"
            >
                <X size={16} />
            </Button>
        </div>
    );
};
