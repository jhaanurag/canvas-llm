'use client';

import React, { useEffect, useRef, type MutableRefObject } from 'react';
import { clsx } from 'clsx';

export type ThemeSeedKey = 'accent' | 'text' | 'background';

type ColorSettingInputProps = {
    label: string;
    title: string;
    seed: ThemeSeedKey;
    /** Committed, resolved value. Only used to keep the picker in step when it changes from outside. */
    value: string;
    sharpEdges: boolean;
    /** Called on every drag tick. Must not set React state. */
    onPreview: (seed: ThemeSeedKey, hex: string) => void;
    /** Called once when the drag ends (native change, blur) or after a 200 ms pause. Sets React state. */
    onCommit: (seed: ThemeSeedKey, hex: string) => void;
};

// Fallback for browsers that do not fire a change event when the picker closes.
const COMMIT_FALLBACK_MS = 200;

function clearFallbackTimer(ref: MutableRefObject<number | null>) {
    if (ref.current !== null) {
        clearTimeout(ref.current);
        ref.current = null;
    }
}

export function ColorSettingInput({ label, title, seed, value, sharpEdges, onPreview, onCommit }: ColorSettingInputProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    // True between the first input tick and the end of the drag. Stops the value sync below from fighting the picker.
    const editingRef = useRef(false);
    const fallbackTimerRef = useRef<number | null>(null);

    // Keep the picker in step with the committed value (Reset, mode switch, stored prefs), without touching it mid-drag.
    useEffect(() => {
        const el = inputRef.current;
        if (el && !editingRef.current && el.value !== value) el.value = value;
    }, [value]);

    // The native change event fires when the picker closes. React's onChange would also fire on every drag tick, so listen natively.
    useEffect(() => {
        const el = inputRef.current;
        if (!el) return;
        const finish = () => {
            editingRef.current = false;
            clearFallbackTimer(fallbackTimerRef);
            onCommit(seed, el.value);
        };
        el.addEventListener('change', finish);
        el.addEventListener('blur', finish);
        return () => {
            el.removeEventListener('change', finish);
            el.removeEventListener('blur', finish);
            clearFallbackTimer(fallbackTimerRef);
        };
    }, [seed, onCommit]);

    const handleInput = (e: React.FormEvent<HTMLInputElement>) => {
        const next = e.currentTarget.value;
        editingRef.current = true;
        onPreview(seed, next);
        clearFallbackTimer(fallbackTimerRef);
        fallbackTimerRef.current = window.setTimeout(() => {
            fallbackTimerRef.current = null;
            onCommit(seed, next);
        }, COMMIT_FALLBACK_MS);
    };

    return (
        <label
            className={clsx(
                "inline-flex h-8 items-center justify-center gap-1.5 border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-2.5 text-[10px] font-semibold uppercase tracking-[0.08em] transition-colors cursor-pointer",
                sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
            )}
            title={title}
        >
            <span>{label}</span>
            <input
                ref={inputRef}
                type="color"
                defaultValue={value}
                onInput={handleInput}
                className="h-5 w-5 cursor-pointer border-none bg-transparent p-0"
            />
        </label>
    );
}
