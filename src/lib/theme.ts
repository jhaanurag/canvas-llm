/**
 * Colour system. Every theme colour is derived from three seeds (accent, text,
 * background) and a dark-mode flag.
 *
 * Maths is done in OKLab / OKLCH. Output is hex: #rrggbb, or #rrggbbaa for alpha
 * tints, so it can be used anywhere a colour goes and concatenated with alpha
 * suffixes. Pure module, no dependencies.
 */

export type ThemeSeeds = {
    accent: string;
    text: string;
    background: string;
    dark: boolean;
};

export const LIGHT_DEFAULTS = { accent: '#0f766e', text: '#1b2b33', background: '#fff8ed' } as const;
export const DARK_DEFAULTS = { accent: '#25c5b7', text: '#ebf3f4', background: '#101f2a' } as const;

const AA_TEXT = 4.5;

type Rgb = { r: number; g: number; b: number };
type Oklab = { l: number; a: number; b: number };
type Oklch = { l: number; c: number; h: number };

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function parseHex(input: string): Rgb | null {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(input.trim());
    if (!m) return null;
    let h = m[1].toLowerCase();
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const channel = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
    return { r: channel(0), g: channel(2), b: channel(4) };
}

const toHexByte = (x: number) => Math.round(clamp01(x) * 255).toString(16).padStart(2, '0');

function rgbToHex({ r, g, b }: Rgb): string {
    return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}

function withAlpha(hex: string, alpha: number): string {
    return `${hex}${toHexByte(alpha)}`;
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function rgbToOklab({ r, g, b }: Rgb): Oklab {
    const lr = toLinear(r);
    const lg = toLinear(g);
    const lb = toLinear(b);
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return {
        l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    };
}

function oklabToLinear({ l, a, b }: Oklab): [number, number, number] {
    const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = l - 0.0894841775 * a - 1.291485548 * b;
    const L = l_ ** 3;
    const M = m_ ** 3;
    const S = s_ ** 3;
    return [
        4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
        -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
        -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
    ];
}

const inGamut = (lin: number[]) => lin.every((c) => c >= -1e-4 && c <= 1 + 1e-4);

const labToLch = ({ l, a, b }: Oklab): Oklch => ({
    l,
    c: Math.hypot(a, b),
    h: (Math.atan2(b, a) * 180 / Math.PI + 360) % 360,
});

const hexToLch = (hex: string): Oklch => labToLch(rgbToOklab(parseHex(hex)!));

// OKLCH to sRGB. Out-of-gamut colours keep lightness and hue and lose chroma until they fit.
function lchToRgb({ l, c, h }: Oklch): Rgb {
    const L = clamp01(l);
    const hr = (h * Math.PI) / 180;
    const linearAt = (chroma: number) => oklabToLinear({ l: L, a: chroma * Math.cos(hr), b: chroma * Math.sin(hr) });
    let lin = linearAt(c);
    if (!inGamut(lin)) {
        let lo = 0;
        let hi = c;
        for (let i = 0; i < 24; i++) {
            const mid = (lo + hi) / 2;
            if (inGamut(linearAt(mid))) lo = mid;
            else hi = mid;
        }
        lin = linearAt(lo);
    }
    return {
        r: toSrgb(clamp01(lin[0])),
        g: toSrgb(clamp01(lin[1])),
        b: toSrgb(clamp01(lin[2])),
    };
}

const lchToHex = (lch: Oklch) => rgbToHex(lchToRgb(lch));

// Mix two hex colours in OKLab. t = 0 gives a, t = 1 gives b.
function mix(a: string, b: string, t: number): string {
    const A = rgbToOklab(parseHex(a)!);
    const B = rgbToOklab(parseHex(b)!);
    return lchToHex(labToLch({
        l: A.l + (B.l - A.l) * t,
        a: A.a + (B.a - A.a) * t,
        b: A.b + (B.b - A.b) * t,
    }));
}

function relativeLuminance(hex: string): number {
    const { r, g, b } = parseHex(hex)!;
    return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG 2.x contrast ratio between two hex colours (alpha ignored). */
export function contrastRatio(a: string, b: string): number {
    if (!parseHex(a) || !parseHex(b)) throw new Error(`contrastRatio: invalid colour ${a} / ${b}`);
    const la = relativeLuminance(a);
    const lb = relativeLuminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Moves the lightness of `fg` (hue and chroma kept) away from the backgrounds until
 * it meets `min` against every one of them. Gives up at pure black or white.
 */
function ensureContrast(fg: string, backgrounds: string[], min: number): string {
    const worst = (c: string) => Math.min(...backgrounds.map((bg) => contrastRatio(c, bg)));
    if (worst(fg) >= min) return fg;
    const step = relativeLuminance(backgrounds[0]) < 0.179 ? 0.005 : -0.005;
    let lch = hexToLch(fg);
    let out = fg;
    for (let i = 0; i < 400; i++) {
        lch = { ...lch, l: clamp01(lch.l + step) };
        out = lchToHex(lch);
        if (worst(out) >= min) return out;
        if (lch.l <= 0 || lch.l >= 1) break;
    }
    return out;
}

/** First candidate that meets AA against the fill, otherwise the highest-contrast one. */
function pickForeground(fill: string, candidates: string[]): string {
    let best = candidates[0];
    let bestRatio = -1;
    for (const c of candidates) {
        const ratio = contrastRatio(c, fill);
        if (ratio >= AA_TEXT) return c;
        if (ratio > bestRatio) {
            best = c;
            bestRatio = ratio;
        }
    }
    return best;
}

const normaliseHex = (hex: string) => rgbToHex(parseHex(hex)!);

/**
 * Turns the raw seeds into the ones that will be used. Invalid input falls back to the
 * mode default. A seed still at the other mode's default takes this mode's default.
 * A background or text seed whose lightness does not fit the mode has its OKLCH lightness
 * inverted (hue and chroma kept).
 */
export function resolveSeeds({ accent, text, background, dark }: ThemeSeeds): { accent: string; text: string; background: string } {
    const defaults = dark ? DARK_DEFAULTS : LIGHT_DEFAULTS;
    const other = dark ? LIGHT_DEFAULTS : DARK_DEFAULTS;
    const read = (value: string, key: keyof typeof defaults) => {
        if (!parseHex(value)) return defaults[key];
        const hex = normaliseHex(value);
        return hex === other[key] ? defaults[key] : hex;
    };

    const invertIfWrongLightness = (hex: string, wantLight: boolean) => {
        const lch = hexToLch(hex);
        if ((lch.l > 0.5) === wantLight) return hex;
        return lchToHex({ ...lch, l: clamp(1 - lch.l, 0.12, 0.98) });
    };

    return {
        accent: read(accent, 'accent'),
        text: invertIfWrongLightness(read(text, 'text'), dark),
        background: invertIfWrongLightness(read(background, 'background'), !dark),
    };
}

/** Every CSS variable the app uses, keyed with its leading `--`. */
export function generateTheme(seeds: ThemeSeeds): Record<string, string> {
    const { dark } = seeds;
    const resolved = resolveSeeds(seeds);
    const accent = resolved.accent;
    const base = hexToLch(resolved.background);

    // Surfaces: the seed is the card. Light mode sinks the page a little, dark mode lifts the card.
    const page = lchToHex({ ...base, l: clamp01(base.l + (dark ? 0 : -0.03)) });
    const card = lchToHex({ ...base, l: clamp01(dark ? Math.max(base.l + 0.035, 0.14) : base.l) });
    const muted = mix(card, resolved.text, 0.06);
    const secondary = mix(card, resolved.text, 0.1);
    const accentTint = mix(card, accent, 0.14);
    const surfaces = [page, card, muted, secondary, accentTint];

    const fg = ensureContrast(resolved.text, surfaces, AA_TEXT);
    const mutedFg = ensureContrast(mix(fg, page, 0.35), [muted, page, card], AA_TEXT);
    const border = mix(card, fg, 0.2);
    const input = mix(card, fg, 0.14);

    const primary = accent;
    const primaryFg = pickForeground(primary, [resolved.background, fg, '#fdfdfb', '#111111']);

    const accentLch = hexToLch(accent);
    const semanticChroma = clamp(accentLch.c, 0.12, 0.2);
    const semantic = (hue: number, lightL: number, darkL: number) => {
        const fill = ensureContrast(lchToHex({ l: dark ? darkL : lightL, c: semanticChroma, h: hue }), [page, card], AA_TEXT);
        return { fill, fg: pickForeground(fill, [resolved.background, fg, '#fdfdfb', '#111111']) };
    };
    const destructive = semantic(25, 0.55, 0.74);
    const success = semantic(150, 0.5, 0.74);
    const warning = semantic(75, 0.6, 0.8);

    const chart = (offset: number) => lchToHex({
        l: dark ? 0.75 : 0.62,
        c: clamp(accentLch.c, 0.1, 0.18),
        h: (accentLch.h + offset + 360) % 360,
    });

    // Message kinds: accent hue rotated, with lightness suited to the mode.
    const messageKind = (hue: number, chroma: number) => {
        const bg = lchToHex({ l: dark ? 0.28 : 0.955, c: chroma * 0.35, h: hue });
        const border = lchToHex({ l: dark ? 0.42 : 0.82, c: chroma * 0.6, h: hue });
        const text = ensureContrast(lchToHex({ l: dark ? 0.9 : 0.36, c: chroma, h: hue }), [bg], AA_TEXT);
        return { bg, border, fg: text };
    };
    const msgChroma = clamp(accentLch.c, 0.06, 0.16);
    const memoryReq = messageKind((accentLch.h + 60) % 360, msgChroma);
    const memoryRes = messageKind((accentLch.h + 320) % 360, msgChroma);
    const compressed = messageKind(accentLch.h, 0.015);

    return {
        '--background': page,
        '--foreground': fg,
        '--card': card,
        '--card-foreground': fg,
        '--popover': card,
        '--popover-foreground': fg,
        '--primary': primary,
        '--primary-foreground': primaryFg,
        '--secondary': secondary,
        '--secondary-foreground': fg,
        '--muted': muted,
        '--muted-foreground': mutedFg,
        '--accent': accentTint,
        '--accent-foreground': fg,
        '--destructive': destructive.fill,
        '--destructive-foreground': destructive.fg,
        '--success': success.fill,
        '--success-foreground': success.fg,
        '--warning': warning.fill,
        '--warning-foreground': warning.fg,
        '--border': border,
        '--input': input,
        '--ring': accent,
        '--chart-1': primary,
        '--chart-2': chart(120),
        '--chart-3': chart(240),
        '--chart-4': chart(60),
        '--chart-5': chart(180),
        '--sidebar': card,
        '--sidebar-foreground': fg,
        '--sidebar-primary': primary,
        '--sidebar-primary-foreground': primaryFg,
        '--sidebar-accent': muted,
        '--sidebar-accent-foreground': fg,
        '--sidebar-border': border,
        '--sidebar-ring': accent,
        '--msg-memory-req-bg': memoryReq.bg,
        '--msg-memory-req-border': memoryReq.border,
        '--msg-memory-req-fg': memoryReq.fg,
        '--msg-memory-res-bg': memoryRes.bg,
        '--msg-memory-res-border': memoryRes.border,
        '--msg-memory-res-fg': memoryRes.fg,
        '--msg-compressed-bg': compressed.bg,
        '--msg-compressed-border': compressed.border,
        '--msg-compressed-fg': compressed.fg,
        '--canvas-accent': accent,
        '--canvas-accent-70': withAlpha(accent, 0.7),
        '--canvas-grid': withAlpha(fg, dark ? 0.14 : 0.09),
        '--canvas-glass': withAlpha(card, 0.8),
        '--node-accent': accent,
        '--node-accent-15': withAlpha(accent, 0.15),
        '--node-accent-70': withAlpha(accent, 0.7),
    };
}
