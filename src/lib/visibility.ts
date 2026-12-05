import { clsx } from 'clsx';

// How canvas windows (chat, note, drawing) show their chrome when not hovered.
// Hover, focus-within, drag, title editing and sending always show full chrome.

export type WindowPreset = 'solid' | 'focus' | 'ghost';
export type WindowVisibilityMode = WindowPreset | 'custom';
export type TriState = 'on' | 'faded' | 'off';

export type VisibilityToggles = {
    background: boolean;
    border: boolean;
    title: TriState;
    bubbles: boolean;
    inputBar: TriState;
};

export type GlobalVisibility = {
    preset: WindowVisibilityMode;
    custom: VisibilityToggles;
};

export type ResolvedVisibility = VisibilityToggles;

export const WINDOW_PRESETS: WindowPreset[] = ['solid', 'focus', 'ghost'];

export const TRI_STATE_LABELS: Record<TriState, string> = { on: 'On', faded: 'Faded', off: 'Off' };

export const PRESET_LABELS: Record<WindowVisibilityMode, string> = {
    solid: 'Solid',
    focus: 'Focus',
    ghost: 'Ghost',
    custom: 'Custom',
};

// "bubbles off" means message bubbles lose their fill and border but the text stays readable.
export const PRESETS: Record<WindowPreset, VisibilityToggles> = {
    solid: { background: true, border: true, title: 'on', bubbles: true, inputBar: 'on' },
    focus: { background: false, border: true, title: 'faded', bubbles: true, inputBar: 'faded' },
    ghost: { background: false, border: false, title: 'faded', bubbles: false, inputBar: 'off' },
};

export const FULL_CHROME: VisibilityToggles = PRESETS.solid;

export const DEFAULT_GLOBAL_VISIBILITY: GlobalVisibility = { preset: 'focus', custom: PRESETS.focus };

export const WINDOW_VISIBILITY_STORAGE_KEY = 'canvas-window-visibility';

export function resolveVisibility(global: GlobalVisibility, nodeOverride?: WindowPreset): ResolvedVisibility {
    if (nodeOverride) return PRESETS[nodeOverride];
    if (global.preset === 'custom') return global.custom;
    return PRESETS[global.preset];
}

// Global -> Solid -> Focus -> Ghost -> Global (undefined means "use the global setting").
export function nextVisibilityOverride(current: WindowPreset | undefined): WindowPreset | undefined {
    const index = current ? WINDOW_PRESETS.indexOf(current) : -1;
    return index + 1 < WINDOW_PRESETS.length ? WINDOW_PRESETS[index + 1] : undefined;
}

export function describeVisibilityOverride(override: WindowPreset | undefined, global: GlobalVisibility): string {
    return override
        ? `Visibility: ${PRESET_LABELS[override]} (this window)`
        : `Visibility: Global (${PRESET_LABELS[global.preset]})`;
}

export function cycleTriState(value: TriState): TriState {
    return value === 'on' ? 'faded' : value === 'faded' ? 'off' : 'on';
}

function readBool(value: unknown, fallback: boolean): boolean {
    return typeof value === 'boolean' ? value : fallback;
}

function readTri(value: unknown, fallback: TriState): TriState {
    return value === 'on' || value === 'faded' || value === 'off' ? value : fallback;
}

export function parseGlobalVisibility(raw: string | null): GlobalVisibility {
    if (!raw) return DEFAULT_GLOBAL_VISIBILITY;
    try {
        const parsed = JSON.parse(raw) as { preset?: unknown; custom?: Record<string, unknown> };
        const preset: WindowVisibilityMode = parsed.preset === 'solid' || parsed.preset === 'focus' || parsed.preset === 'ghost' || parsed.preset === 'custom'
            ? parsed.preset
            : DEFAULT_GLOBAL_VISIBILITY.preset;
        const fallback = DEFAULT_GLOBAL_VISIBILITY.custom;
        const custom = parsed.custom ?? {};
        return {
            preset,
            custom: {
                background: readBool(custom.background, fallback.background),
                border: readBool(custom.border, fallback.border),
                title: readTri(custom.title, fallback.title),
                bubbles: readBool(custom.bubbles, fallback.bubbles),
                inputBar: readTri(custom.inputBar, fallback.inputBar),
            },
        };
    } catch {
        return DEFAULT_GLOBAL_VISIBILITY;
    }
}

export type ChromeClasses = {
    backgroundOn: boolean;
    bubblesOn: boolean;
    // Outer card: fill, border and shadow.
    shell: string;
    // Header bar: fill and divider line.
    header: string;
    // Header buttons (add, memory, settings, override, delete).
    headerControls: string;
    title: string;
    // Ancestor breadcrumb in the header. Follows the title visibility, but stays muted.
    breadcrumb: string;
    // Assistant and memory bubbles.
    bubble: string;
    // The user's bubble. The primary fill is applied inline when bubbles are on.
    bubbleUser: string;
    bubbleShadow: string;
    // Input bar row (opacity or visibility), and the border colour for the row and its controls.
    inputBar: string;
    inputControl: string;
};

const CARD_SHADOW = 'shadow-lg';
const BUBBLE_SHADOW = 'shadow-[0_2px_7px_color-mix(in_oklab,var(--foreground)_9%,transparent)]';

export function chromeClasses(resolved: ResolvedVisibility, active: boolean, effects: boolean): ChromeClasses {
    const v = active ? FULL_CHROME : resolved;
    const titleOn = v.title === 'on';
    return {
        backgroundOn: v.background,
        bubblesOn: v.bubbles,
        shell: clsx(
            v.background ? 'bg-card' : 'bg-transparent',
            v.border ? 'border-border' : 'border-transparent',
            effects && v.background && CARD_SHADOW,
        ),
        header: titleOn ? 'border-b border-border/60 bg-secondary/40' : 'border-b border-transparent',
        headerControls: titleOn ? '' : 'invisible',
        title: v.title === 'on' ? 'text-foreground' : v.title === 'faded' ? 'text-muted-foreground' : 'invisible',
        breadcrumb: v.title === 'on' ? 'text-muted-foreground' : v.title === 'faded' ? 'text-muted-foreground opacity-60' : 'invisible',
        bubble: v.bubbles ? 'border-border/60 bg-card' : 'border-transparent bg-transparent',
        bubbleUser: v.bubbles ? '' : 'border-transparent bg-transparent text-[color:var(--node-accent)]',
        bubbleShadow: effects && v.bubbles ? BUBBLE_SHADOW : '',
        inputBar: v.inputBar === 'on' ? 'opacity-100' : v.inputBar === 'faded' ? 'opacity-60' : 'invisible',
        inputControl: v.inputBar === 'on' ? 'border-border/60' : 'border-transparent',
    };
}
