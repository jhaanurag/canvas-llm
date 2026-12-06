'use client';

import React, { useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { clsx } from 'clsx';
import { ChevronDown, Keyboard, MapIcon, Moon, Sun } from 'lucide-react';
import { ColorSettingInput, type ThemeSeedKey } from './ColorSettingInput';
import {
    PRESET_LABELS,
    PRESETS,
    TRI_STATE_LABELS,
    WINDOW_PRESETS,
    cycleTriState,
    type GlobalVisibility,
    type VisibilityToggles,
    type WindowPreset,
} from '@/lib/visibility';

export type ConnectionLinesMode = 'show' | 'hover' | 'hide';
export type DockPosition = 'top' | 'bottom';

export const SHORTCUTS_TEXT = 'Shortcuts:\n1 = New Chat\n2 = New Note\n3 = New Drawing\nHold Space + Drag = Pan\nCtrl/Cmd + Wheel or Pinch = Zoom\nCtrl/Cmd + / - = Zoom in / out\nCtrl/Cmd + 0 = Reset zoom';

type SectionId = 'appearance' | 'windows' | 'canvas' | 'chat' | 'help';
type OpenSections = Record<SectionId, boolean>;

const SECTIONS_STORAGE_KEY = 'canvas-settings-sections';
const ALL_OPEN: OpenSections = { appearance: true, windows: true, canvas: true, chat: true, help: true };

// Remembers which groups are expanded. Only read when the panel opens, so it never runs during server render.
function readOpenSections(): OpenSections {
    if (typeof window === 'undefined') return ALL_OPEN;
    try {
        const parsed = JSON.parse(window.localStorage.getItem(SECTIONS_STORAGE_KEY) ?? 'null') as Partial<Record<SectionId, unknown>> | null;
        if (!parsed || typeof parsed !== 'object') return ALL_OPEN;
        return {
            appearance: parsed.appearance !== false,
            windows: parsed.windows !== false,
            canvas: parsed.canvas !== false,
            chat: parsed.chat !== false,
            help: parsed.help !== false,
        };
    } catch {
        return ALL_OPEN;
    }
}

export type SettingsPanelProps = {
    sharpEdges: boolean;
    onSharpEdgesChange: Dispatch<SetStateAction<boolean>>;
    appearance: {
        isDarkMode: boolean;
        onToggleDarkMode: () => void;
        colours: { accent: string; text: string; background: string };
        onPreviewColour: (seed: ThemeSeedKey, hex: string) => void;
        onCommitColour: (seed: ThemeSeedKey, hex: string) => void;
        onResetColours: () => void;
        cornerRadius: number;
        onCornerRadiusChange: Dispatch<SetStateAction<number>>;
    };
    windows: {
        visibility: GlobalVisibility;
        onApplyPreset: (preset: WindowPreset) => void;
        onEditToggles: (patch: Partial<VisibilityToggles>) => void;
        effectsEnabled: boolean;
        onEffectsChange: Dispatch<SetStateAction<boolean>>;
        animationsEnabled: boolean;
        onAnimationsChange: Dispatch<SetStateAction<boolean>>;
    };
    canvas: {
        snapToGrid: boolean;
        onSnapToGridChange: Dispatch<SetStateAction<boolean>>;
        gridResolution: number;
        onGridResolutionChange: Dispatch<SetStateAction<number>>;
        showMinimap: boolean;
        onShowMinimapChange: Dispatch<SetStateAction<boolean>>;
        connectionLines: ConnectionLinesMode;
        onConnectionLinesChange: Dispatch<SetStateAction<ConnectionLinesMode>>;
        showButtonLabels: boolean;
        onShowButtonLabelsChange: Dispatch<SetStateAction<boolean>>;
        dockPosition: DockPosition;
        onDockPositionChange: Dispatch<SetStateAction<DockPosition>>;
    };
    chat: {
        markdownEnabled: boolean;
        onMarkdownChange: Dispatch<SetStateAction<boolean>>;
    };
    onShowShortcuts: () => void;
};

const BUTTON_CLASS = 'inline-flex h-8 min-w-16 items-center justify-center gap-1.5 border border-border/80 bg-background/80 px-3 text-[11px] font-semibold text-foreground transition-colors hover:bg-secondary';
const NOTCHED_CLASS = 'rounded-none';

// One row of a group: label and one-line description on the left, the control on the right. Same height and spacing everywhere.
function SettingRow({ label, description, sharpEdges, children, swatches }: {
    label: string;
    description: string;
    sharpEdges: boolean;
    children?: ReactNode;
    swatches?: ReactNode;
}) {
    return (
        <div className="flex min-h-12 flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0">
                <div className="text-[12px] font-semibold text-foreground">{label}</div>
                <div className="truncate text-[10px] text-muted-foreground">{description}</div>
                {swatches}
            </div>
            {children && (
                <div className={clsx('flex shrink-0 flex-wrap items-center gap-2', sharpEdges && NOTCHED_CLASS)}>{children}</div>
            )}
        </div>
    );
}

function SettingsSection({ title, open, onToggle, children }: {
    title: string;
    open: boolean;
    onToggle: () => void;
    children: ReactNode;
}) {
    return (
        <section className="mt-3 border-t border-border/60 pt-2 first:mt-0 first:border-t-0 first:pt-0">
            <h3>
                <button
                    type="button"
                    aria-expanded={open}
                    onClick={onToggle}
                    className="flex w-full items-center justify-between gap-2 py-1 text-left text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground hover:text-foreground"
                >
                    <span>{title}</span>
                    <ChevronDown size={12} className={clsx('transition-transform', !open && '-rotate-90')} />
                </button>
            </h3>
            {open && <div className="divide-y divide-border/50">{children}</div>}
        </section>
    );
}

function Segmented<T extends string>({ label, options, value, onChange, sharpEdges }: {
    label: string;
    options: readonly (readonly [T, string])[];
    value: T;
    onChange: (next: T) => void;
    sharpEdges: boolean;
}) {
    return (
        <div
            role="radiogroup"
            aria-label={label}
            className={clsx('flex h-8 items-center gap-0.5 border border-border bg-card p-0.5', sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius-sm)]')}
        >
            {options.map(([option, text]) => {
                const selected = option === value;
                return (
                    <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => onChange(option)}
                        className={clsx(
                            'inline-flex h-7 min-w-14 items-center justify-center px-2.5 text-[11px] font-semibold transition-colors',
                            sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius-xs)]',
                            selected ? 'text-primary-foreground' : 'text-foreground hover:bg-secondary'
                        )}
                        style={selected ? { backgroundColor: 'var(--primary)' } : undefined}
                    >
                        {text}
                    </button>
                );
            })}
        </div>
    );
}

function OnOffButton({ on, onToggle, title, sharpEdges }: { on: boolean; onToggle: () => void; title: string; sharpEdges: boolean }) {
    return (
        <button
            type="button"
            className={clsx(BUTTON_CLASS, sharpEdges ? NOTCHED_CLASS : 'rounded-[var(--canvas-radius-sm)]')}
            onClick={onToggle}
            title={title}
        >
            {on ? 'On' : 'Off'}
        </button>
    );
}

const WINDOW_ROWS: { key: keyof VisibilityToggles; label: string }[] = [
    { key: 'background', label: 'Background' },
    { key: 'border', label: 'Border' },
    { key: 'title', label: 'Title' },
    { key: 'bubbles', label: 'Bubbles' },
    { key: 'inputBar', label: 'Input bar' },
];

const SETTINGS_PANEL_COMPONENT = ({ sharpEdges, onSharpEdgesChange, appearance, windows, canvas, chat, onShowShortcuts }: SettingsPanelProps) => {
    const [openSections, setOpenSections] = useState<OpenSections>(readOpenSections);
    const [rowsOpen, setRowsOpen] = useState(false);
    const radiusClass = sharpEdges ? NOTCHED_CLASS : 'rounded-[var(--canvas-radius-sm)]';

    const toggleSection = (id: SectionId) => {
        setOpenSections((prev) => {
            const next = { ...prev, [id]: !prev[id] };
            try {
                window.localStorage.setItem(SECTIONS_STORAGE_KEY, JSON.stringify(next));
            } catch {
                // Storage can be full or blocked. The section still toggles for this session.
            }
            return next;
        });
    };

    // What the granular rows show: the preset's values, or the custom values when Custom is selected.
    const { preset } = windows.visibility;
    const isCustom = preset === 'custom';
    const shownToggles = preset === 'custom' ? windows.visibility.custom : PRESETS[preset];
    const windowModes = [...WINDOW_PRESETS, 'custom' as const];
    const windowModeOptions = windowModes.map((mode) => [mode, PRESET_LABELS[mode]] as const);

    const commitGridResolution = (raw: string) => {
        const next = Number(raw);
        if (!Number.isFinite(next)) return;
        canvas.onGridResolutionChange(Math.max(8, Math.min(120, Math.round(next / 4) * 4)));
    };

    const commitCornerRadius = (raw: string) => {
        const next = Number(raw);
        if (!Number.isFinite(next)) return;
        appearance.onCornerRadiusChange(Math.max(0, Math.min(32, Math.round(next))));
    };

    const paletteNames = ['--background', '--card', '--foreground', '--primary', '--secondary', '--muted', '--border', '--destructive', '--success', '--warning', '--chart-2', '--chart-3', '--msg-memory-req-bg', '--msg-memory-res-bg'];

    return (
        <div
            className={clsx(
                'pointer-events-auto relative z-[2200] flex max-h-[calc(100vh-8rem)] w-full max-w-[min(100vw-1.5rem,78rem)] flex-col overflow-y-auto overscroll-contain border border-border/80 bg-card/95 px-3.5 py-3 text-foreground shadow-lg backdrop-blur-md',
                canvas.dockPosition === 'top' ? 'order-3' : 'order-1',
                sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius)]'
            )}
        >
            <SettingsSection title="Appearance" open={openSections.appearance} onToggle={() => toggleSection('appearance')}>
                <SettingRow label="Dark mode" description="Switch between dark and light mode." sharpEdges={sharpEdges}>
                    <button
                        type="button"
                        className={clsx(BUTTON_CLASS, radiusClass)}
                        onClick={appearance.onToggleDarkMode}
                        title="Toggle dark mode"
                    >
                        {appearance.isDarkMode ? <Moon size={13} className="text-primary" /> : <Sun size={13} className="text-warning" />}
                        <span>{appearance.isDarkMode ? 'Dark' : 'Light'}</span>
                    </button>
                </SettingRow>
                <SettingRow
                    label="Colours"
                    description="Accent, text and background. Drag previews live."
                    sharpEdges={sharpEdges}
                    swatches={(
                        <div className="mt-1.5 flex items-center gap-1" aria-label="Palette preview">
                            {paletteNames.map((name) => (
                                <span
                                    key={name}
                                    title={name}
                                    className="h-3 w-3 shrink-0 border border-border/60"
                                    style={{ backgroundColor: `var(${name})` }}
                                />
                            ))}
                        </div>
                    )}
                >
                    <ColorSettingInput label="Accent" title="Accent color" seed="accent" value={appearance.colours.accent} sharpEdges={sharpEdges} onPreview={appearance.onPreviewColour} onCommit={appearance.onCommitColour} />
                    <ColorSettingInput label="Text" title="Foreground / Text color" seed="text" value={appearance.colours.text} sharpEdges={sharpEdges} onPreview={appearance.onPreviewColour} onCommit={appearance.onCommitColour} />
                    <ColorSettingInput label="BG" title="Background color" seed="background" value={appearance.colours.background} sharpEdges={sharpEdges} onPreview={appearance.onPreviewColour} onCommit={appearance.onCommitColour} />
                    <button
                        type="button"
                        onClick={appearance.onResetColours}
                        className={clsx(BUTTON_CLASS, 'px-2.5 text-[10px] uppercase tracking-[0.08em]', radiusClass)}
                        title="Reset colours to the defaults for this mode"
                    >
                        Reset colours
                    </button>
                </SettingRow>
                <SettingRow label="Corner radius" description="Rounding for windows and controls, 0 to 32 px." sharpEdges={sharpEdges}>
                    <input
                        type="number"
                        aria-label="Corner radius"
                        min={0}
                        max={32}
                        step={1}
                        value={appearance.cornerRadius}
                        onChange={(e) => commitCornerRadius(e.target.value)}
                        className={clsx('h-8 w-16 border border-border/80 bg-background/80 px-2 text-[11px] font-semibold text-foreground', radiusClass)}
                    />
                </SettingRow>
                <SettingRow label="Edge style" description="Sharp removes all rounding. Rounded uses the radius above." sharpEdges={sharpEdges}>
                    <Segmented
                        label="Edge style"
                        sharpEdges={sharpEdges}
                        value={sharpEdges ? 'sharp' : 'rounded'}
                        onChange={(next) => onSharpEdgesChange(next === 'sharp')}
                        options={[['rounded', 'Rounded'], ['sharp', 'Sharp']] as const}
                    />
                </SettingRow>
            </SettingsSection>

            <SettingsSection title="Windows" open={openSections.windows} onToggle={() => toggleSection('windows')}>
                <SettingRow label="Windows at rest" description="How windows look when not hovered. Hover always shows everything." sharpEdges={sharpEdges}>
                    <Segmented
                        label="Windows at rest"
                        sharpEdges={sharpEdges}
                        value={windows.visibility.preset}
                        onChange={(next) => (next === 'custom' ? windows.onEditToggles({}) : windows.onApplyPreset(next))}
                        options={windowModeOptions}
                    />
                </SettingRow>
                {!isCustom && (
                    <SettingRow label="Fine-tune rows" description="Set each part yourself. Editing a row switches to Custom." sharpEdges={sharpEdges}>
                        <button
                            type="button"
                            aria-expanded={rowsOpen}
                            className={clsx(BUTTON_CLASS, radiusClass)}
                            onClick={() => setRowsOpen((prev) => !prev)}
                        >
                            {rowsOpen ? 'Hide rows' : 'Show rows'}
                        </button>
                    </SettingRow>
                )}
                {(isCustom || rowsOpen) && (
                    <div className="grid grid-cols-2 gap-1.5 py-2.5 sm:grid-cols-5">
                        {WINDOW_ROWS.map(({ key, label }) => {
                            const value = shownToggles[key];
                            const text = key === 'title' || key === 'inputBar'
                                ? TRI_STATE_LABELS[value as 'on' | 'faded' | 'off']
                                : value ? 'On' : 'Off';
                            return (
                                <button
                                    key={key}
                                    type="button"
                                    className={clsx('inline-flex h-8 items-center justify-between gap-2 border border-border/80 bg-background/80 px-2.5 text-[11px] font-semibold text-foreground hover:bg-secondary', radiusClass)}
                                    onClick={() => {
                                        if (key === 'title' || key === 'inputBar') {
                                            windows.onEditToggles({ [key]: cycleTriState(value as 'on' | 'faded' | 'off') });
                                        } else {
                                            windows.onEditToggles({ [key]: !value });
                                        }
                                    }}
                                    title={`Toggle ${label.toLowerCase()} at rest`}
                                >
                                    <span className="opacity-80">{label}</span>
                                    <span>{text}</span>
                                </button>
                            );
                        })}
                    </div>
                )}
                <SettingRow label="Effects" description="Shadows, grid and blur." sharpEdges={sharpEdges}>
                    <OnOffButton on={windows.effectsEnabled} onToggle={() => windows.onEffectsChange(!windows.effectsEnabled)} title="Toggle effects" sharpEdges={sharpEdges} />
                </SettingRow>
                <SettingRow label="Animations" description="Chat entrance motion and AI activity effects." sharpEdges={sharpEdges}>
                    <OnOffButton on={windows.animationsEnabled} onToggle={() => windows.onAnimationsChange(!windows.animationsEnabled)} title="Toggle animations" sharpEdges={sharpEdges} />
                </SettingRow>
            </SettingsSection>

            <SettingsSection title="Canvas" open={openSections.canvas} onToggle={() => toggleSection('canvas')}>
                <SettingRow label="Snap to grid" description={`Snap windows to a ${canvas.gridResolution}px grid.`} sharpEdges={sharpEdges}>
                    <OnOffButton on={canvas.snapToGrid} onToggle={() => canvas.onSnapToGridChange(!canvas.snapToGrid)} title="Toggle snapping" sharpEdges={sharpEdges} />
                    <input
                        type="number"
                        aria-label="Grid resolution"
                        min={8}
                        max={120}
                        step={4}
                        value={canvas.gridResolution}
                        onChange={(e) => commitGridResolution(e.target.value)}
                        className={clsx('h-8 w-16 border border-border/80 bg-background/80 px-2 text-[11px] font-semibold text-foreground', radiusClass)}
                    />
                </SettingRow>
                <SettingRow label="Minimap" description="Overview of every window in the corner." sharpEdges={sharpEdges}>
                    <button
                        type="button"
                        className={clsx(BUTTON_CLASS, radiusClass)}
                        onClick={() => canvas.onShowMinimapChange(!canvas.showMinimap)}
                        title="Toggle minimap"
                    >
                        <MapIcon size={13} />
                        {canvas.showMinimap ? 'Shown' : 'Hidden'}
                    </button>
                </SettingRow>
                <SettingRow label="Connection lines" description="Curves from parent to child windows." sharpEdges={sharpEdges}>
                    <Segmented
                        label="Connection lines"
                        sharpEdges={sharpEdges}
                        value={canvas.connectionLines}
                        onChange={canvas.onConnectionLinesChange}
                        options={[['show', 'Show'], ['hover', 'Hover only'], ['hide', 'Hide']] as const}
                    />
                </SettingRow>
                <SettingRow label="Button labels" description="Text labels on the dock buttons." sharpEdges={sharpEdges}>
                    <button
                        type="button"
                        className={clsx(BUTTON_CLASS, radiusClass)}
                        onClick={() => canvas.onShowButtonLabelsChange(!canvas.showButtonLabels)}
                        title="Toggle button labels"
                    >
                        {canvas.showButtonLabels ? 'Shown' : 'Hidden'}
                    </button>
                </SettingRow>
                <SettingRow label="Dock position" description="Place the dock at the top or bottom." sharpEdges={sharpEdges}>
                    <Segmented
                        label="Dock position"
                        sharpEdges={sharpEdges}
                        value={canvas.dockPosition}
                        onChange={canvas.onDockPositionChange}
                        options={[['top', 'Top'], ['bottom', 'Bottom']] as const}
                    />
                </SettingRow>
            </SettingsSection>

            <SettingsSection title="Chat" open={openSections.chat} onToggle={() => toggleSection('chat')}>
                <SettingRow label="Markdown" description="Render formatting and let the AI use Markdown." sharpEdges={sharpEdges}>
                    <OnOffButton on={chat.markdownEnabled} onToggle={() => chat.onMarkdownChange(!chat.markdownEnabled)} title="Toggle Markdown rendering and formatting" sharpEdges={sharpEdges} />
                </SettingRow>
            </SettingsSection>

            <SettingsSection title="Help" open={openSections.help} onToggle={() => toggleSection('help')}>
                <SettingRow label="Keyboard shortcuts" description="Keys for new windows, panning and zoom." sharpEdges={sharpEdges}>
                    <button
                        type="button"
                        className={clsx(BUTTON_CLASS, radiusClass)}
                        onClick={onShowShortcuts}
                        title="Help & Shortcuts"
                    >
                        <Keyboard size={13} />
                        Show
                    </button>
                </SettingRow>
            </SettingsSection>
        </div>
    );
};

export const SettingsPanel = React.memo(SETTINGS_PANEL_COMPONENT);
