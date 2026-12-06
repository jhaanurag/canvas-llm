
'use client';

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { Node, Connection, Message, CanvasState, ContextItem, MemoryEntry, NodeRelation } from '@/types';
import { ChatNode } from './ChatNode';
import { NoteNode } from './NoteNode';
import { DrawingNode } from './DrawingNode';
import { ColorSettingInput, type ThemeSeedKey } from './ColorSettingInput';
import { SelectionMenu } from '@/components/ui/SelectionMenu';
import { DARK_DEFAULTS, LIGHT_DEFAULTS, generateTheme, resolveSeeds, type ThemeSeeds } from '@/lib/theme';
import {
    DEFAULT_GLOBAL_VISIBILITY,
    PRESET_LABELS,
    PRESETS,
    TRI_STATE_LABELS,
    WINDOW_PRESETS,
    WINDOW_VISIBILITY_STORAGE_KEY,
    cycleTriState,
    nextVisibilityOverride,
    parseGlobalVisibility,
    type GlobalVisibility,
    type VisibilityToggles,
    type WindowPreset,
} from '@/lib/visibility';
import { v4 as uuidv4 } from 'uuid';
import { clsx } from 'clsx';
import { Hand, Image as ImageIcon, Keyboard, MapIcon, MessageSquare, Moon, MousePointer2, Pencil, Settings2, StickyNote, Sun, ZoomIn, ZoomOut } from 'lucide-react';

const WORLD_MIN_X = -5000;
const WORLD_MAX_X = 5000;
const WORLD_MIN_Y = -5000;
const WORLD_MAX_Y = 5000;
const WORLD_WIDTH = WORLD_MAX_X - WORLD_MIN_X;
const WORLD_HEIGHT = WORLD_MAX_Y - WORLD_MIN_Y;
const UNSAVED_DRAFT_KEY = 'canvas-unsaved-state';
const ZOOM_MIN = 0.2;
const ZOOM_MAX = 2.5;
const ZOOM_BUTTON_STEP = 1.15;
const CHAT_NODE_HEIGHT = 500;

function clampZoom(value: number) {
    return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
}

// Last theme written to <html>. Only vars whose value changed are set, and an unchanged seed set costs nothing.
let appliedThemeKey = '';
let appliedThemeVars: Record<string, string> = {};

function applyThemeToRoot(seeds: ThemeSeeds) {
    const key = `${seeds.accent}|${seeds.text}|${seeds.background}|${seeds.dark}`;
    if (key === appliedThemeKey) return;
    appliedThemeKey = key;
    const vars = generateTheme(seeds);
    const style = document.documentElement.style;
    for (const name of Object.keys(vars)) {
        if (vars[name] !== appliedThemeVars[name]) style.setProperty(name, vars[name]);
    }
    appliedThemeVars = vars;
    try {
        window.localStorage.setItem('canvas-theme-vars', JSON.stringify(vars));
    } catch {
        // Storage can be full or blocked. The theme still applies for this session.
    }
}

/**
 * Centers the viewport on the last-touched node (nodes are kept in
 * z-order via bringToFront, so the last array entry is the most
 * recently active one) instead of defaulting to the world origin.
 */
function computeInitialOffset(nodes: Node[]): { x: number; y: number } {
    if (typeof window === 'undefined' || nodes.length === 0) {
        return { x: 0, y: 0 };
    }

    const lastNode = nodes[nodes.length - 1];
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const targetX = viewportWidth / 2 - (lastNode.x + lastNode.width / 2);
    const targetY = viewportHeight / 2 - (lastNode.y + lastNode.height / 2);

    const minOffsetX = viewportWidth - WORLD_MAX_X;
    const maxOffsetX = -WORLD_MIN_X;
    const minOffsetY = viewportHeight - WORLD_MAX_Y;
    const maxOffsetY = -WORLD_MIN_Y;

    return {
        x: minOffsetX > maxOffsetX ? (minOffsetX + maxOffsetX) / 2 : Math.min(maxOffsetX, Math.max(minOffsetX, targetX)),
        y: minOffsetY > maxOffsetY ? (minOffsetY + maxOffsetY) / 2 : Math.min(maxOffsetY, Math.max(minOffsetY, targetY)),
    };
}

function readStoredCanvasDraft(): CanvasState | null {
    if (typeof window === 'undefined') {
        return null;
    }

    const rawDraft = window.localStorage.getItem(UNSAVED_DRAFT_KEY);
    if (!rawDraft) {
        return null;
    }

    try {
        const parsed = JSON.parse(rawDraft) as CanvasState;
        return {
            nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
            connections: Array.isArray(parsed.connections) ? parsed.connections : [],
            contextBuffer: Array.isArray(parsed.contextBuffer) ? parsed.contextBuffer : [],
        };
    } catch {
        window.localStorage.removeItem(UNSAVED_DRAFT_KEY);
        return null;
    }
}

function hasCanvasContent(state: CanvasState | null) {
    return Boolean(
        state &&
        (state.nodes.length > 0 || state.connections.length > 0 || (state.contextBuffer?.length ?? 0) > 0)
    );
}

function sanitizeStateForStorage(state: CanvasState): CanvasState {
    return {
        nodes: state.nodes.map((node) => ({
            ...node,
            messages: node.messages.map((message) => ({
                ...message,
                attachments: undefined,
            })),
            initialAttachments: undefined,
        })),
        connections: state.connections,
        contextBuffer: (state.contextBuffer ?? []).map(({ id, text, sourceNodeId }) => ({
            id,
            text,
            sourceNodeId,
        })),
    };
}

type ConnectorBox = { id: string; x: number; y: number; width: number; height: number };
type ConnectorLink = { id: string; parent: ConnectorBox; child: ConnectorBox };
type AncestorRef = { id: string; title: string };

function toConnectorBox(node: Node): ConnectorBox {
    return { id: node.id, x: node.x, y: node.y, width: node.width, height: node.height };
}

// Connections only fill in for nodes that have no parentId (older drafts).
function fallbackParentIds(connections: Connection[]) {
    const parents = new Map<string, string>();
    for (const connection of connections) {
        if (!parents.has(connection.toId)) parents.set(connection.toId, connection.fromId);
    }
    return parents;
}

function parentIdOf(node: Node, fallback: Map<string, string>) {
    return node.parentId ?? fallback.get(node.id);
}

// One link per child whose parent still exists. Links to deleted parents are skipped.
function buildConnectorLinks(nodes: Node[], connections: Connection[]): ConnectorLink[] {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const fallback = fallbackParentIds(connections);
    const links: ConnectorLink[] = [];
    for (const child of nodes) {
        const parentId = parentIdOf(child, fallback);
        const parent = parentId && parentId !== child.id ? byId.get(parentId) : undefined;
        if (!parent) continue;
        links.push({ id: `${parent.id}>${child.id}`, parent: toConnectorBox(parent), child: toConnectorBox(child) });
    }
    return links;
}

// Ancestors root-first. Stops at a missing node or a cycle, so deleted ancestors are skipped.
function buildAncestorChain(node: Node, byId: Map<string, Node>, fallback: Map<string, string>): AncestorRef[] {
    const chain: AncestorRef[] = [];
    const seen = new Set<string>([node.id]);
    let parentId = parentIdOf(node, fallback);
    while (parentId && !seen.has(parentId)) {
        const parent = byId.get(parentId);
        if (!parent) break;
        seen.add(parent.id);
        chain.unshift({ id: parent.id, title: parent.title?.trim() || 'Untitled' });
        parentId = parentIdOf(parent, fallback);
    }
    return chain;
}

// Right edge of the parent to the left edge of the child, with horizontal control points.
// If the child sits to the left, use the nearest edges (parent left, child right) instead.
function connectorPath(parent: ConnectorBox, child: ConnectorBox) {
    const goesLeft = child.x + child.width / 2 < parent.x + parent.width / 2;
    const startX = goesLeft ? parent.x : parent.x + parent.width;
    const startY = parent.y + parent.height / 2;
    const endX = goesLeft ? child.x + child.width : child.x;
    const endY = child.y + child.height / 2;
    const reach = Math.max(60, Math.abs(endX - startX) * 0.4) * (goesLeft ? -1 : 1);
    return {
        d: `M ${startX} ${startY} C ${startX + reach} ${startY} ${endX - reach} ${endY} ${endX} ${endY}`,
        endX,
        endY,
    };
}

// 'all' draws every link ("Show"). 'hovered' draws only the hovered node's family ("Hover only").
type ConnectorScope = 'all' | 'hovered';
type ConnectionLinesMode = 'show' | 'hover' | 'hide';

function parseConnectionLines(raw: string | null): ConnectionLinesMode {
    return raw === 'show' || raw === 'hide' ? raw : 'hover';
}

function linksOfFamily(links: ConnectorLink[], id: string | null) {
    if (id === null) return [];
    return links.filter((link) => link.parent.id === id || link.child.id === id);
}

function buildConnectorPaths(links: ConnectorLink[]) {
    return links.map((link) => ({ link, ...connectorPath(link.parent, link.child) }));
}

type ConnectorLayerProps = {
    links: ConnectorLink[];
    // Geometry and parent ids as one string. The memo compares this, so typing in a chat never re-renders the curves.
    linkKey: string;
    hoveredId: string | null;
    animate: boolean;
    scope: ConnectorScope;
};

// Lives inside the transformed layer, so it pans and zooms with the nodes. Stroke is non-scaling, so width stays in screen pixels.
// Path strings are memoised on the link geometry. Hover only changes stroke and opacity, so it never recomputes them.
const ConnectorLayerComponent = ({ links, hoveredId, animate, scope }: ConnectorLayerProps) => {
    const allPaths = useMemo(() => (scope === 'all' ? buildConnectorPaths(links) : []), [links, scope]);
    const familyPaths = useMemo(
        () => (scope === 'hovered' ? buildConnectorPaths(linksOfFamily(links, hoveredId)) : []),
        [links, hoveredId, scope]
    );
    const drawn = scope === 'all' ? allPaths : familyPaths;
    return (
        <svg
            aria-hidden="true"
            className="absolute left-0 top-0"
            width={1}
            height={1}
            style={{ overflow: 'visible', pointerEvents: 'none' }}
        >
            {drawn.map(({ link, d, endX, endY }) => {
                const isRelated = hoveredId !== null && (link.parent.id === hoveredId || link.child.id === hoveredId);
                const opacity = hoveredId === null ? 0.25 : isRelated ? 1 : 0.1;
                const transition = animate ? 'stroke-opacity 150ms ease-out, fill-opacity 150ms ease-out, stroke-width 150ms ease-out' : undefined;
                return (
                    // data-link-* let the drag preview find and move these curves without a React render.
                    <g key={link.id} data-link-parent={link.parent.id} data-link-child={link.child.id}>
                        <path
                            d={d}
                            fill="none"
                            strokeWidth={isRelated ? 2 : 1.5}
                            vectorEffect="non-scaling-stroke"
                            style={{ stroke: 'var(--primary)', strokeOpacity: opacity, transition }}
                        />
                        <circle cx={endX} cy={endY} r={3} style={{ fill: 'var(--primary)', fillOpacity: opacity, transition }} />
                    </g>
                );
            })}
        </svg>
    );
};

const ConnectorLayer = React.memo(ConnectorLayerComponent, (prev, next) => (
    prev.linkKey === next.linkKey &&
    prev.hoveredId === next.hoveredId &&
    prev.animate === next.animate &&
    prev.scope === next.scope
));

export const InfiniteCanvas = () => {
    const [initialDraft] = useState<CanvasState | null>(() => readStoredCanvasDraft());

    const [nodes, setNodes] = useState<Node[]>(() => initialDraft?.nodes ?? []);
    const [connections, setConnections] = useState<Connection[]>(() => initialDraft?.connections ?? []);
    const [offset, setOffset] = useState(() => computeInitialOffset(initialDraft?.nodes ?? []));
    const [zoom, setZoom] = useState(1);
    // will-change: transform only while actively zooming. A promoted layer is
    // rasterised once and then bitmap-scaled, which blurs text; dropping the
    // hint after the gesture settles makes the browser re-raster crisply.
    const [isZooming, setIsZooming] = useState(false);
    const zoomSettleTimerRef = useRef<number | null>(null);
    const [isPanning, setIsPanning] = useState(false);
    const [activeTool, setActiveTool] = useState('select');
    const [contextBuffer, setContextBuffer] = useState<ContextItem[]>(() => initialDraft?.contextBuffer ?? []);
    const [globalSelection, setGlobalSelection] = useState<{ text: string; x: number; y: number; nodeId: string } | null>(null);
    const [showCanvasSettings, setShowCanvasSettings] = useState(false);
    // "Effects" (formerly Beautiful/Fast): shadows, grid and blur. It is still persisted under the legacy
    // 'canvas-ui-mode' key with 'beautiful'/'fast' values, so renaming that key would reset existing users' setting.
    const [effectsEnabled, setEffectsEnabled] = useState(true);
    const [windowVisibility, setWindowVisibility] = useState<GlobalVisibility>(DEFAULT_GLOBAL_VISIBILITY);
    const [snapToGrid, setSnapToGrid] = useState(true);
    const [gridResolution, setGridResolution] = useState(20);
    const [sharpEdges, setSharpEdges] = useState(false);
    const [cornerRadius, setCornerRadius] = useState(18);
    const [accentColor, setAccentColor] = useState<string>(LIGHT_DEFAULTS.accent);
    const [surfaceColor, setSurfaceColor] = useState<string>(LIGHT_DEFAULTS.background);
    const [textColor, setTextColor] = useState<string>(LIGHT_DEFAULTS.text);
    const [isDarkMode, setIsDarkMode] = useState(false);
    // Seeds after mode fixes (defaults swap, lightness inversion). Used for picker values.
    const resolvedSeeds = useMemo(() => resolveSeeds({
        accent: accentColor,
        text: textColor,
        background: surfaceColor,
        dark: isDarkMode,
    }), [accentColor, textColor, surfaceColor, isDarkMode]);
    // The seeds currently painted. During a colour drag this runs ahead of the committed state above.
    const themeDraftRef = useRef<ThemeSeeds>({ accent: LIGHT_DEFAULTS.accent, text: LIGHT_DEFAULTS.text, background: LIGHT_DEFAULTS.background, dark: false });
    const themeFrameRef = useRef<number | null>(null);
    const [preferencesLoaded, setPreferencesLoaded] = useState(false);
    const [isSpacePanning, setIsSpacePanning] = useState(false);
    const [dockPosition, setDockPosition] = useState<'top' | 'bottom'>('top');
    const [showMinimap, setShowMinimap] = useState(true);
    const [connectionLines, setConnectionLines] = useState<ConnectionLinesMode>('hover');
    const [showButtonLabels, setShowButtonLabels] = useState(true);
    const [animationsEnabled, setAnimationsEnabled] = useState(true);
    const [markdownEnabled, setMarkdownEnabled] = useState(true);
    const [isMinimapHovered, setIsMinimapHovered] = useState(false);
    const [isMinimapDragging, setIsMinimapDragging] = useState(false);
    // Window the pointer is over. Drives the parent/child highlight.
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [isPanAnimating, setIsPanAnimating] = useState(false);
    const panAnimTimerRef = useRef<number | null>(null);
    // Memoised windows keep the panToNode they were rendered with, so it reads nodes and the animation flag through refs.
    const nodesRef = useRef(nodes);
    const animationsEnabledRef = useRef(animationsEnabled);
    const canvasRef = useRef<HTMLDivElement>(null);
    const minimapRef = useRef<HTMLDivElement>(null);
    const offsetRef = useRef(offset);
    // Written synchronously in applyZoomAt so rapid wheel/pinch events never read a stale zoom.
    const zoomRef = useRef(1);
    const gestureActiveRef = useRef(false);
    const activeToolRef = useRef(activeTool);
    const pendingPanDeltaRef = useRef({ x: 0, y: 0 });
    const panFrameRef = useRef<number | null>(null);
    const panPointerIdRef = useRef<number | null>(null);
    const minimapPointerIdRef = useRef<number | null>(null);
    const lastPanPointRef = useRef({ x: 0, y: 0 });
    const lastSelectionRef = useRef('');
    const isSpacePanningRef = useRef(false);
    const saveTimerRef = useRef<number | null>(null);
    const lastSavedSnapshotRef = useRef(
        initialDraft && hasCanvasContent(initialDraft)
            ? JSON.stringify(sanitizeStateForStorage(initialDraft))
            : ''
    );
    const spawnIndexRef = useRef(0);

    useEffect(() => {
        offsetRef.current = offset;
    }, [offset]);

    useEffect(() => {
        nodesRef.current = nodes;
        animationsEnabledRef.current = animationsEnabled;
    }, [nodes, animationsEnabled]);

    useEffect(() => {
        activeToolRef.current = activeTool;
    }, [activeTool]);

    useEffect(() => {
        isSpacePanningRef.current = isSpacePanning;
    }, [isSpacePanning]);

    useEffect(() => {
        return () => {
            if (panFrameRef.current !== null) {
                cancelAnimationFrame(panFrameRef.current);
            }
            if (themeFrameRef.current !== null) {
                cancelAnimationFrame(themeFrameRef.current);
            }
            if (saveTimerRef.current !== null) {
                clearTimeout(saveTimerRef.current);
            }
            if (panAnimTimerRef.current !== null) {
                window.clearTimeout(panAnimTimerRef.current);
            }
        };
    }, []);

    useEffect(() => {
        const storedMode = window.localStorage.getItem('canvas-ui-mode');
        const nextEffectsEnabled = storedMode === 'beautiful' ? true : storedMode === 'fast' ? false : true;

        const storedSnap = window.localStorage.getItem('canvas-snap-to-grid');
        const nextSnapToGrid = storedSnap === 'off' ? false : true;
        const storedGridResolution = Number(window.localStorage.getItem('canvas-grid-resolution') || '20');
        const nextGridResolution = Number.isFinite(storedGridResolution) && storedGridResolution >= 8 && storedGridResolution <= 120
            ? Math.round(storedGridResolution)
            : 20;
        const storedEdges = window.localStorage.getItem('canvas-edge-mode');
        const nextSharpEdges = storedEdges === 'sharp';
        const storedCornerRadius = Number(window.localStorage.getItem('canvas-corner-radius') || '18');
        const nextCornerRadius = Number.isFinite(storedCornerRadius) && storedCornerRadius >= 0 && storedCornerRadius <= 32
            ? Math.round(storedCornerRadius)
            : 18;
        const storedAccentColor = window.localStorage.getItem('canvas-accent-color');
        const nextAccentColor = storedAccentColor && /^#[0-9A-Fa-f]{6}$/.test(storedAccentColor)
            ? storedAccentColor
            : LIGHT_DEFAULTS.accent;
        const storedSurfaceColor = window.localStorage.getItem('canvas-surface-color');
        const nextSurfaceColor = storedSurfaceColor && /^#[0-9A-Fa-f]{6}$/.test(storedSurfaceColor)
            ? storedSurfaceColor
            : LIGHT_DEFAULTS.background;
        const storedTextColor = window.localStorage.getItem('canvas-text-color');
        const storedTheme = window.localStorage.getItem('canvas-theme');
        const nextIsDarkMode = storedTheme
            ? storedTheme === 'dark'
            : (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);
        const nextTextColor = storedTextColor && /^#[0-9A-Fa-f]{6}$/.test(storedTextColor)
            ? storedTextColor
            : (nextIsDarkMode ? DARK_DEFAULTS.text : LIGHT_DEFAULTS.text);
        const storedDockPosition = window.localStorage.getItem('canvas-dock-position');
        const nextDockPosition: 'top' | 'bottom' = storedDockPosition === 'bottom' ? 'bottom' : 'top';
        const storedShowMinimap = window.localStorage.getItem('canvas-show-minimap');
        const nextShowMinimap = storedShowMinimap === 'off' ? false : true;
        const storedShowButtonLabels = window.localStorage.getItem('canvas-show-button-labels');
        const nextShowButtonLabels = storedShowButtonLabels === 'off' ? false : true;
        const storedAnimationsEnabled = window.localStorage.getItem('canvas-animations-enabled');
        const nextAnimationsEnabled = storedAnimationsEnabled === 'off' ? false : true;
        const storedMarkdownEnabled = window.localStorage.getItem('canvas-markdown');
        const nextMarkdownEnabled = storedMarkdownEnabled === 'off' ? false : true;
        const nextWindowVisibility = parseGlobalVisibility(window.localStorage.getItem(WINDOW_VISIBILITY_STORAGE_KEY));
        const nextConnectionLines = parseConnectionLines(window.localStorage.getItem('canvas-connection-lines'));

        const raf = requestAnimationFrame(() => {
            setEffectsEnabled(nextEffectsEnabled);
            setWindowVisibility(nextWindowVisibility);
            setSnapToGrid(nextSnapToGrid);
            setGridResolution(nextGridResolution);
            setSharpEdges(nextSharpEdges);
            setCornerRadius(nextCornerRadius);
            setAccentColor(nextAccentColor);
            setSurfaceColor(nextSurfaceColor);
            setTextColor(nextTextColor);
            setIsDarkMode(nextIsDarkMode);
            if (nextIsDarkMode) {
                document.documentElement.classList.add('dark');
            } else {
                document.documentElement.classList.remove('dark');
            }
            setDockPosition(nextDockPosition);
            setShowMinimap(nextShowMinimap);
            setConnectionLines(nextConnectionLines);
            setShowButtonLabels(nextShowButtonLabels);
            setAnimationsEnabled(nextAnimationsEnabled);
            setMarkdownEnabled(nextMarkdownEnabled);
            setPreferencesLoaded(true);
        });
        return () => cancelAnimationFrame(raf);
    }, []);

    // Debounced so a burst of changes writes once. Colour only reaches here at commit points, not on every drag tick.
    useEffect(() => {
        if (!preferencesLoaded) return;
        const timer = window.setTimeout(() => {
            window.localStorage.setItem('canvas-ui-mode', effectsEnabled ? 'beautiful' : 'fast');
            window.localStorage.setItem('canvas-snap-to-grid', snapToGrid ? 'on' : 'off');
            window.localStorage.setItem('canvas-grid-resolution', String(gridResolution));
            window.localStorage.setItem('canvas-edge-mode', sharpEdges ? 'sharp' : 'rounded');
            window.localStorage.setItem('canvas-corner-radius', String(cornerRadius));
            window.localStorage.setItem('canvas-accent-color', accentColor);
            window.localStorage.setItem('canvas-surface-color', surfaceColor);
            window.localStorage.setItem('canvas-text-color', textColor);
            window.localStorage.setItem('canvas-theme', isDarkMode ? 'dark' : 'light');
            window.localStorage.setItem('canvas-dock-position', dockPosition);
            window.localStorage.setItem('canvas-show-minimap', showMinimap ? 'on' : 'off');
            window.localStorage.setItem('canvas-connection-lines', connectionLines);
            window.localStorage.setItem('canvas-show-button-labels', showButtonLabels ? 'on' : 'off');
            window.localStorage.setItem('canvas-animations-enabled', animationsEnabled ? 'on' : 'off');
            window.localStorage.setItem('canvas-markdown', markdownEnabled ? 'on' : 'off');
            window.localStorage.setItem(WINDOW_VISIBILITY_STORAGE_KEY, JSON.stringify(windowVisibility));
        }, 300);
        return () => clearTimeout(timer);
    }, [preferencesLoaded, effectsEnabled, windowVisibility, snapToGrid, gridResolution, sharpEdges, cornerRadius, accentColor, surfaceColor, textColor, dockPosition, showMinimap, connectionLines, showButtonLabels, animationsEnabled, markdownEnabled, isDarkMode]);

    useEffect(() => {
        if (!preferencesLoaded) return;
        if (isDarkMode) {
            document.documentElement.classList.add('dark');
        } else {
            document.documentElement.classList.remove('dark');
        }
    }, [isDarkMode, preferencesLoaded]);

    // Every theme colour is derived from the committed seeds. Writing them onto <html> means portals and popovers get them too.
    // Waits for saved preferences, so the defaults never overwrite the stored theme vars before they load.
    useEffect(() => {
        if (!preferencesLoaded) return;
        themeDraftRef.current = { accent: accentColor, text: textColor, background: surfaceColor, dark: isDarkMode };
        applyThemeToRoot(themeDraftRef.current);
    }, [preferencesLoaded, accentColor, textColor, surfaceColor, isDarkMode]);

    // Drag ticks only update the DOM. One frame per burst of ticks, no React state.
    const previewThemeSeed = useCallback((seed: ThemeSeedKey, hex: string) => {
        themeDraftRef.current = { ...themeDraftRef.current, [seed]: hex };
        if (themeFrameRef.current !== null) return;
        themeFrameRef.current = requestAnimationFrame(() => {
            themeFrameRef.current = null;
            applyThemeToRoot(themeDraftRef.current);
        });
    }, []);

    // Drag end (or pause fallback): store the seed in React state, which also drives persistence.
    const commitThemeSeed = useCallback((seed: ThemeSeedKey, hex: string) => {
        themeDraftRef.current = { ...themeDraftRef.current, [seed]: hex };
        applyThemeToRoot(themeDraftRef.current);
        if (seed === 'accent') setAccentColor(hex);
        else if (seed === 'text') setTextColor(hex);
        else setSurfaceColor(hex);
    }, []);

    const toggleDarkMode = useCallback(() => {
        setIsDarkMode((prev) => !prev);
    }, []);
    const markLocalEdit = useCallback(() => {}, []);

    const persistedCanvasState = useMemo(() => sanitizeStateForStorage({
        nodes,
        connections,
        contextBuffer,
    }), [nodes, connections, contextBuffer]);

    useEffect(() => {
        if (saveTimerRef.current !== null) {
            clearTimeout(saveTimerRef.current);
        }
        const snapshot = JSON.stringify(persistedCanvasState);
        if (snapshot === lastSavedSnapshotRef.current) return;

        saveTimerRef.current = window.setTimeout(() => {
            window.localStorage.setItem(UNSAVED_DRAFT_KEY, snapshot);
            lastSavedSnapshotRef.current = snapshot;
        }, 700);

        return () => {
            if (saveTimerRef.current !== null) {
                clearTimeout(saveTimerRef.current);
            }
        };
    }, [persistedCanvasState]);

    // Global selection listener for better reliability across all DOM elements and textareas
    useEffect(() => {
        const handleSelectionChange = () => {
            // Wait for next tick to ensure selection is complete and layout is stable
            requestAnimationFrame(() => {
                const activeEl = document.activeElement as HTMLElement | null;
                if (activeEl?.closest('[data-selection-menu]') || document.querySelector('[data-selection-menu]:hover')) {
                    return;
                }

                let selectedText = '';
                let rect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null = null;
                let targetNodeId = '';

                // 1. Check if active element is an input or textarea with selected text (Notes, Prompts, Memory)
                if (activeEl && (activeEl instanceof HTMLTextAreaElement || activeEl instanceof HTMLInputElement)) {
                    const start = activeEl.selectionStart;
                    const end = activeEl.selectionEnd;
                    if (typeof start === 'number' && typeof end === 'number' && end > start) {
                        const val = activeEl.value.substring(start, end).trim();
                        if (val.length > 0) {
                            selectedText = val;
                            const elRect = activeEl.getBoundingClientRect();
                            rect = {
                                left: elRect.left,
                                top: elRect.top,
                                right: elRect.right,
                                bottom: elRect.bottom,
                                width: elRect.width,
                                height: elRect.height,
                            };
                            targetNodeId = activeEl.closest('[data-node-id]')?.getAttribute('data-node-id') || '';
                        }
                    }
                }

                // 2. Check window.getSelection() for standard DOM text selection (Messages, Spans, Titles)
                if (!selectedText) {
                    const sel = window.getSelection();
                    const val = sel?.toString().trim();
                    if (val && val.length > 0 && sel && sel.rangeCount > 0) {
                        try {
                            const range = sel.getRangeAt(0);
                            const r = range.getBoundingClientRect();
                            if (r.width > 0 || r.height > 0) {
                                selectedText = val;
                                rect = {
                                    left: r.left,
                                    top: r.top,
                                    right: r.right,
                                    bottom: r.bottom,
                                    width: r.width,
                                    height: r.height,
                                };
                                const container = range.commonAncestorContainer;
                                const el = container instanceof Element ? container : container.parentElement;
                                targetNodeId = el?.closest('[data-node-id]')?.getAttribute('data-node-id') || '';
                            }
                        } catch {
                            // Ignore errors from getRangeAt if selection is invalid
                        }
                    }
                }

                if (selectedText && rect) {
                    // Position menu nicely above or below selection
                    const menuWidth = 180;
                    const menuHeight = 42;
                    const centerX = rect.left + (rect.width / 2);
                    const clampedX = Math.max(12, Math.min(window.innerWidth - menuWidth - 12, centerX - (menuWidth / 2)));

                    let clampedY: number;
                    if (rect.top - menuHeight - 8 >= 50) {
                        // Place above selection
                        clampedY = rect.top - menuHeight - 8;
                    } else {
                        // Place below selection
                        clampedY = rect.bottom + 8;
                    }
                    clampedY = Math.max(12, Math.min(window.innerHeight - menuHeight - 12, clampedY));

                    const selectionKey = `${targetNodeId}:${selectedText}:${Math.round(clampedX)}:${Math.round(clampedY)}`;
                    if (lastSelectionRef.current === selectionKey) return;
                    lastSelectionRef.current = selectionKey;

                    setGlobalSelection({
                        text: selectedText,
                        x: clampedX,
                        y: clampedY,
                        nodeId: targetNodeId
                    });
                } else {
                    lastSelectionRef.current = '';
                    setGlobalSelection(null);
                }
            });
        };

        document.addEventListener('selectionchange', handleSelectionChange);
        window.addEventListener('mouseup', handleSelectionChange);
        window.addEventListener('keyup', handleSelectionChange);
        return () => {
            document.removeEventListener('selectionchange', handleSelectionChange);
            window.removeEventListener('mouseup', handleSelectionChange);
            window.removeEventListener('keyup', handleSelectionChange);
        };
    }, []);

    // screen = world * zoom + offset (the layer uses transform: translate(offset) scale(zoom), origin 0 0)
    const screenToWorld = useCallback((screenX: number, screenY: number) => {
        const currentOffset = offsetRef.current;
        const currentZoom = zoomRef.current;
        return {
            x: (screenX - currentOffset.x) / currentZoom,
            y: (screenY - currentOffset.y) / currentZoom,
        };
    }, []);

    const worldToScreen = useCallback((worldX: number, worldY: number) => {
        const currentOffset = offsetRef.current;
        const currentZoom = zoomRef.current;
        return {
            x: worldX * currentZoom + currentOffset.x,
            y: worldY * currentZoom + currentOffset.y,
        };
    }, []);

    const startPanning = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        setIsPanning(true);
        panPointerIdRef.current = e.pointerId;
        lastPanPointRef.current = { x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
        e.preventDefault();
    }, []);

    const shouldIgnorePanTarget = useCallback((target: HTMLElement) => {
        return Boolean(
            target.closest('[data-ui-overlay]') ||
            target.closest('[data-selection-menu]') ||
            target.closest('[data-no-pan]') ||
            target.closest('button, input, textarea, select, a, [role="button"], [contenteditable="true"], [data-no-pan]')
        );
    }, []);

    const shouldIgnorePanStartTarget = useCallback((target: HTMLElement) => {
        return Boolean(
            target.closest('[data-ui-overlay]') ||
            target.closest('[data-selection-menu]')
        );
    }, []);

    const clamp = useCallback((value: number, min: number, max: number) => {
        return Math.min(max, Math.max(min, value));
    }, []);

    const clampOffsetToWorld = useCallback((nextOffset: { x: number; y: number }, currentZoom: number) => {
        const viewportWidth = canvasRef.current?.clientWidth ?? window.innerWidth;
        const viewportHeight = canvasRef.current?.clientHeight ?? window.innerHeight;

        // Screen edges of the world at this zoom: world * zoom + offset must cover the viewport.
        const minOffsetX = viewportWidth - WORLD_MAX_X * currentZoom;
        const maxOffsetX = -WORLD_MIN_X * currentZoom;
        const minOffsetY = viewportHeight - WORLD_MAX_Y * currentZoom;
        const maxOffsetY = -WORLD_MIN_Y * currentZoom;

        const x = minOffsetX > maxOffsetX
            ? (minOffsetX + maxOffsetX) / 2
            : clamp(nextOffset.x, minOffsetX, maxOffsetX);
        const y = minOffsetY > maxOffsetY
            ? (minOffsetY + maxOffsetY) / 2
            : clamp(nextOffset.y, minOffsetY, maxOffsetY);

        return { x, y };
    }, [clamp]);

    const clampNodePosition = useCallback((x: number, y: number, width: number, height: number) => {
        return {
            x: clamp(x, WORLD_MIN_X, WORLD_MAX_X - width),
            y: clamp(y, WORLD_MIN_Y, WORLD_MAX_Y - height),
        };
    }, [clamp]);

    const flushPendingPan = useCallback(() => {
        if (panFrameRef.current !== null) {
            cancelAnimationFrame(panFrameRef.current);
            panFrameRef.current = null;
        }

        const { x, y } = pendingPanDeltaRef.current;
        if (x !== 0 || y !== 0) {
            setOffset((prev) => clampOffsetToWorld({
                x: prev.x + x,
                y: prev.y + y,
            }, zoomRef.current));
            pendingPanDeltaRef.current = { x: 0, y: 0 };
        }
    }, [clampOffsetToWorld]);

    const onPointerDownCapture = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (activeToolRef.current !== 'hand' && !isSpacePanningRef.current) return;
        if (e.button !== 0 && e.button !== 1) return;
        const target = e.target as HTMLElement;
        if (shouldIgnorePanStartTarget(target)) return;
        startPanning(e);
        e.stopPropagation();
    }, [shouldIgnorePanStartTarget, startPanning]);

    const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        const target = e.target as HTMLElement;
        const isInteractive = Boolean(target.closest('.pointer-events-auto'));
        if (shouldIgnorePanTarget(target)) return;

        const canPanWithMouse = e.button === 1 || (e.button === 0 && (activeToolRef.current === 'hand' || isSpacePanningRef.current));
        const canPanWithTouch = e.pointerType === 'touch' && !isInteractive;
        if (canPanWithMouse || canPanWithTouch) {
            startPanning(e);
        }

        // Clear selection menu when tapping on empty canvas (but not on nodes or menu)
        if (!target.closest('[data-selection-menu]') &&
            !target.closest('.pointer-events-auto') &&
            (target === canvasRef.current || target.classList.contains('canvas-area'))) {
            setGlobalSelection(null);
            setShowCanvasSettings(false);
        }
    }, [shouldIgnorePanTarget, startPanning]);

    const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (isPanning) {
            if (panPointerIdRef.current !== null && e.pointerId !== panPointerIdRef.current) return;

            const dx = e.clientX - lastPanPointRef.current.x;
            const dy = e.clientY - lastPanPointRef.current.y;
            lastPanPointRef.current = { x: e.clientX, y: e.clientY };

            pendingPanDeltaRef.current.x += dx;
            pendingPanDeltaRef.current.y += dy;

            if (panFrameRef.current === null) {
                panFrameRef.current = requestAnimationFrame(() => {
                    panFrameRef.current = null;
                    flushPendingPan();
                });
            }
            if (e.pointerType === 'touch') {
                e.preventDefault();
            }
        }
    }, [isPanning, flushPendingPan]);

    const onPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (panPointerIdRef.current !== null && e.pointerId !== panPointerIdRef.current) return;
        setIsPanning(false);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
        panPointerIdRef.current = null;
        flushPendingPan();
    }, [flushPendingPan]);

    // Sets the zoom (clamped) and keeps the world point under screen point (anchorX, anchorY) fixed.
    // Zoom and offset are updated in the same order, so the anchor math stays consistent
    // even when several wheel events land before React re-renders.
    const applyZoomAt = useCallback((requestedZoom: number, anchorX: number, anchorY: number) => {
        const prevZoom = zoomRef.current;
        const nextZoom = clampZoom(requestedZoom);
        if (nextZoom === prevZoom) return;
        const ratio = nextZoom / prevZoom;
        zoomRef.current = nextZoom;
        setZoom(nextZoom);
        setIsZooming(true);
        if (zoomSettleTimerRef.current !== null) window.clearTimeout(zoomSettleTimerRef.current);
        zoomSettleTimerRef.current = window.setTimeout(() => {
            zoomSettleTimerRef.current = null;
            setIsZooming(false);
        }, 150);
        setOffset((prev) => clampOffsetToWorld({
            x: anchorX - (anchorX - prev.x) * ratio,
            y: anchorY - (anchorY - prev.y) * ratio,
        }, nextZoom));
    }, [clampOffsetToWorld]);

    const getCanvasAnchor = useCallback((clientX: number, clientY: number) => {
        const rect = canvasRef.current?.getBoundingClientRect();
        return {
            x: clientX - (rect?.left ?? 0),
            y: clientY - (rect?.top ?? 0),
        };
    }, []);

    const zoomAroundViewportCenter = useCallback((requestedZoom: number) => {
        const width = canvasRef.current?.clientWidth ?? window.innerWidth;
        const height = canvasRef.current?.clientHeight ?? window.innerHeight;
        applyZoomAt(requestedZoom, width / 2, height / 2);
    }, [applyZoomAt]);

    const zoomIn = useCallback(() => zoomAroundViewportCenter(zoomRef.current * ZOOM_BUTTON_STEP), [zoomAroundViewportCenter]);
    const zoomOut = useCallback(() => zoomAroundViewportCenter(zoomRef.current / ZOOM_BUTTON_STEP), [zoomAroundViewportCenter]);
    const resetZoom = useCallback(() => zoomAroundViewportCenter(1), [zoomAroundViewportCenter]);

    const updateOffsetFromMinimapPointer = useCallback((clientX: number, clientY: number) => {
        const minimapEl = minimapRef.current;
        if (!minimapEl) return;
        const rect = minimapEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const x = Math.min(Math.max(clientX - rect.left, 0), rect.width);
        const y = Math.min(Math.max(clientY - rect.top, 0), rect.height);
        const worldX = WORLD_MIN_X + (x / rect.width) * WORLD_WIDTH;
        const worldY = WORLD_MIN_Y + (y / rect.height) * WORLD_HEIGHT;

        // Same top-left semantics as before, now scaled: screen 0 maps to the world point.
        const currentZoom = zoomRef.current;
        setOffset(clampOffsetToWorld({
            x: -worldX * currentZoom,
            y: -worldY * currentZoom,
        }, currentZoom));
    }, [clampOffsetToWorld]);

    // Centres the node on screen. Zoom is kept; clamping still applies at the world edges.
    const panToNode = useCallback((id: string) => {
        const target = nodesRef.current.find((node) => node.id === id);
        if (!target) return;
        const viewportWidth = canvasRef.current?.clientWidth ?? window.innerWidth;
        const viewportHeight = canvasRef.current?.clientHeight ?? window.innerHeight;
        const currentZoom = zoomRef.current;
        const centerX = target.x + target.width / 2;
        const centerY = target.y + target.height / 2;
        if (animationsEnabledRef.current) {
            setIsPanAnimating(true);
            if (panAnimTimerRef.current !== null) window.clearTimeout(panAnimTimerRef.current);
            panAnimTimerRef.current = window.setTimeout(() => {
                panAnimTimerRef.current = null;
                setIsPanAnimating(false);
            }, 340);
        }
        setOffset(clampOffsetToWorld({
            x: viewportWidth / 2 - centerX * currentZoom,
            y: viewportHeight / 2 - centerY * currentZoom,
        }, currentZoom));
    }, [clampOffsetToWorld]);

    const setNodeHovered = useCallback((id: string, hovered: boolean) => {
        // Returning prev when nothing changes lets React skip the re-render.
        setHoveredNodeId((prev) => {
            if (hovered) return prev === id ? prev : id;
            return prev === id ? null : prev;
        });
    }, []);

    const onMinimapPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.stopPropagation();
        minimapPointerIdRef.current = e.pointerId;
        setIsMinimapDragging(true);
        e.currentTarget.setPointerCapture(e.pointerId);
        updateOffsetFromMinimapPointer(e.clientX, e.clientY);
    }, [updateOffsetFromMinimapPointer]);

    const onMinimapPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (!isMinimapDragging) return;
        if (minimapPointerIdRef.current !== null && minimapPointerIdRef.current !== e.pointerId) return;
        e.preventDefault();
        e.stopPropagation();
        updateOffsetFromMinimapPointer(e.clientX, e.clientY);
    }, [isMinimapDragging, updateOffsetFromMinimapPointer]);

    const onMinimapPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (minimapPointerIdRef.current !== null && minimapPointerIdRef.current !== e.pointerId) return;
        e.preventDefault();
        e.stopPropagation();
        setIsMinimapDragging(false);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
        minimapPointerIdRef.current = null;
    }, []);

    useEffect(() => {
        const syncOffsetWithinBounds = () => {
            setOffset((prev) => clampOffsetToWorld(prev, zoomRef.current));
        };
        syncOffsetWithinBounds();
        window.addEventListener('resize', syncOffsetWithinBounds);
        return () => window.removeEventListener('resize', syncOffsetWithinBounds);
    }, [clampOffsetToWorld]);

    // Native, non-passive listeners. React's onWheel is passive, so preventDefault() there
    // cannot stop Ctrl+wheel / trackpad pinch from zooming the browser page.
    useEffect(() => {
        const el = canvasRef.current;
        if (!el) return;

        const handleWheel = (e: WheelEvent) => {
            if (e.ctrlKey) {
                // Ctrl+wheel and trackpad pinch both arrive as wheel events with ctrlKey set.
                e.preventDefault();
                if (gestureActiveRef.current) return;
                // Normalise line/page deltas (Firefox) to pixel-sized deltas before the exponential.
                const deltaY = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 800 : e.deltaY;
                // Clamp so one mouse-wheel notch (~100) zooms about 14%, not 63%. Small trackpad deltas stay smooth.
                const clampedDelta = Math.max(-50, Math.min(50, deltaY));
                const anchor = getCanvasAnchor(e.clientX, e.clientY);
                applyZoomAt(zoomRef.current * Math.exp(-clampedDelta * 0.003), anchor.x, anchor.y);
                return;
            }

            const target = e.target as HTMLElement;
            if (shouldIgnorePanTarget(target)) return;
            e.preventDefault();
            setOffset((prev) => clampOffsetToWorld({
                x: prev.x - e.deltaX,
                y: prev.y - e.deltaY,
            }, zoomRef.current));
        };

        // Safari (macOS) reports trackpad pinch as gesture events with a cumulative scale.
        let gestureStartZoom = 1;
        const handleGestureStart = (e: Event) => {
            e.preventDefault();
            gestureActiveRef.current = true;
            gestureStartZoom = zoomRef.current;
        };
        const handleGestureChange = (e: Event) => {
            e.preventDefault();
            const gesture = e as Event & { scale: number; clientX: number; clientY: number };
            const anchor = getCanvasAnchor(gesture.clientX, gesture.clientY);
            applyZoomAt(gestureStartZoom * gesture.scale, anchor.x, anchor.y);
        };
        const handleGestureEnd = (e: Event) => {
            e.preventDefault();
            gestureActiveRef.current = false;
        };

        el.addEventListener('wheel', handleWheel, { passive: false });
        el.addEventListener('gesturestart', handleGestureStart, { passive: false });
        el.addEventListener('gesturechange', handleGestureChange, { passive: false });
        el.addEventListener('gestureend', handleGestureEnd);
        return () => {
            el.removeEventListener('wheel', handleWheel);
            el.removeEventListener('gesturestart', handleGestureStart);
            el.removeEventListener('gesturechange', handleGestureChange);
            el.removeEventListener('gestureend', handleGestureEnd);
        };
    }, [applyZoomAt, clampOffsetToWorld, getCanvasAnchor, shouldIgnorePanTarget]);

    const addNode = useCallback((type: Node['type'], x: number, y: number, parentId?: string, sourceSelection?: string, overrides?: Partial<Node>) => {
        markLocalEdit();
        const world = screenToWorld(x, y);
        const width = type === 'chat' ? 400 : type === 'note' ? 250 : 400;
        const height = type === 'chat' ? CHAT_NODE_HEIGHT : type === 'note' ? 200 : 400;
        const rawX = snapToGrid ? Math.round(world.x / gridResolution) * gridResolution : world.x;
        const rawY = snapToGrid ? Math.round(world.y / gridResolution) * gridResolution : world.y;
        const clamped = clampNodePosition(rawX, rawY, width, height);
        const newNode: Node = {
            id: uuidv4(),
            type,
            x: clamped.x,
            y: clamped.y,
            width,
            height,
            messages: [],
            content: '',
            parentId,
            sourceSelection,
            color: type === 'chat' ? `#${Math.floor(Math.random() * 16777215).toString(16)}` : undefined,
            memoryEntries: type === 'chat' ? [] : undefined,
            createdAt: Date.now(),
            ...overrides,
        };
        setNodes((prev) => [...prev, newNode]);
        if (parentId) {
            setConnections((prev) => [...prev, {
                id: uuidv4(),
                fromId: parentId,
                toId: newNode.id,
            }]);
        }
        return newNode;
    }, [clampNodePosition, gridResolution, markLocalEdit, screenToWorld, snapToGrid]);

    const getNextSpawnScreenPoint = useCallback((type: Node['type']) => {
        spawnIndexRef.current += 1;
        // Half the node size in world units, converted to screen pixels so the node is centred on screen.
        const currentZoom = zoomRef.current;
        return {
            x: window.innerWidth / 2 - (type === 'note' ? 125 : 200) * currentZoom,
            y: window.innerHeight / 2 - (type === 'note' ? 100 : type === 'drawing' ? 200 : 250) * currentZoom,
        };
    }, []);

    const snapValue = useCallback((value: number) => (
        snapToGrid ? Math.round(value / gridResolution) * gridResolution : value
    ), [gridResolution, snapToGrid]);

    const updateNodePos = useCallback((id: string, x: number, y: number) => {
        markLocalEdit();
        const nextX = snapValue(x);
        const nextY = snapValue(y);
        setNodes((prev) => prev.map((n) => {
            if (n.id !== id) return n;
            const clamped = clampNodePosition(nextX, nextY, n.width, n.height);
            return { ...n, x: clamped.x, y: clamped.y };
        }));
    }, [clampNodePosition, markLocalEdit, snapValue]);

    // Drag ticks never touch React state. The dragged window, its curves and its minimap dot are moved in the DOM,
    // at most once per frame. The position is committed to state once, on pointer up.
    const dragPreviewRef = useRef<{ id: string; x: number; y: number } | null>(null);
    const dragFrameRef = useRef<number | null>(null);

    const resolveDragPosition = useCallback((id: string, x: number, y: number) => {
        const node = nodesRef.current.find((entry) => entry.id === id);
        if (!node) return null;
        return clampNodePosition(snapValue(x), snapValue(y), node.width, node.height);
    }, [clampNodePosition, snapValue]);

    const paintDragPreview = useCallback((id: string, x: number, y: number) => {
        const root = canvasRef.current;
        const node = nodesRef.current.find((entry) => entry.id === id);
        if (!root || !node) return;
        const box: ConnectorBox = { id, x, y, width: node.width, height: node.height };
        const boxOf = (nodeId: string): ConnectorBox | undefined => {
            if (nodeId === id) return box;
            const other = nodesRef.current.find((entry) => entry.id === nodeId);
            return other ? toConnectorBox(other) : undefined;
        };

        const el = root.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`);
        if (el) {
            el.style.left = `${x}px`;
            el.style.top = `${y}px`;
        }
        root.querySelectorAll<SVGGElement>(`g[data-link-parent="${CSS.escape(id)}"], g[data-link-child="${CSS.escape(id)}"]`).forEach((group) => {
            const parent = boxOf(group.dataset.linkParent ?? '');
            const child = boxOf(group.dataset.linkChild ?? '');
            if (!parent || !child) return;
            const { d, endX, endY } = connectorPath(parent, child);
            group.querySelector('path')?.setAttribute('d', d);
            const end = group.querySelector('circle');
            if (end) {
                end.setAttribute('cx', String(endX));
                end.setAttribute('cy', String(endY));
            }
        });
        const dot = root.querySelector<HTMLElement>(`[data-minimap-node="${CSS.escape(id)}"]`);
        if (dot) {
            dot.style.left = `${((x - WORLD_MIN_X) / WORLD_WIDTH) * 100}%`;
            dot.style.top = `${((y - WORLD_MIN_Y) / WORLD_HEIGHT) * 100}%`;
        }
    }, []);

    const previewNodePosition = useCallback((id: string, x: number, y: number) => {
        const next = resolveDragPosition(id, x, y);
        if (!next) return;
        dragPreviewRef.current = { id, x: next.x, y: next.y };
        if (dragFrameRef.current !== null) return;
        dragFrameRef.current = requestAnimationFrame(() => {
            dragFrameRef.current = null;
            const preview = dragPreviewRef.current;
            if (preview) paintDragPreview(preview.id, preview.x, preview.y);
        });
    }, [paintDragPreview, resolveDragPosition]);

    const commitNodePosition = useCallback((id: string, x: number, y: number) => {
        if (dragFrameRef.current !== null) {
            cancelAnimationFrame(dragFrameRef.current);
            dragFrameRef.current = null;
        }
        dragPreviewRef.current = null;
        // Paint the final spot now. React only writes the DOM when a prop changes, so a drag that ends where it started would otherwise keep a stale spot.
        const next = resolveDragPosition(id, x, y);
        if (next) paintDragPreview(id, next.x, next.y);
        updateNodePos(id, x, y);
    }, [paintDragPreview, resolveDragPosition, updateNodePos]);

    const bringToFront = useCallback((id: string) => {
        setNodes(prev => {
            const node = prev.find(n => n.id === id);
            if (!node || prev[prev.length - 1].id === id) return prev;
            return [...prev.filter(n => n.id !== id), node];
        });
    }, []);

    const updateNodeMessages = useCallback((id: string, messages: Message[]) => {
        markLocalEdit();
        setNodes((prev) => prev.map(n => n.id === id ? { ...n, messages } : n));
    }, [markLocalEdit]);

    const updateNodeMemoryEntries = useCallback((id: string, memoryEntries: MemoryEntry[]) => {
        markLocalEdit();
        setNodes((prev) => prev.map(n => n.id === id ? { ...n, memoryEntries } : n));
    }, [markLocalEdit]);

    const updateNodeContent = useCallback((id: string, content: string) => {
        markLocalEdit();
        setNodes((prev) => prev.map(n => n.id === id ? { ...n, content } : n));
    }, [markLocalEdit]);

    const updateNodeTitle = useCallback((id: string, title: string) => {
        markLocalEdit();
        setNodes((prev) => prev.map(n => n.id === id ? { ...n, title } : n));
    }, [markLocalEdit]);

    const updateNodeSystemPrompt = useCallback((id: string, systemPrompt: string) => {
        markLocalEdit();
        setNodes((prev) => prev.map(n => n.id === id ? { ...n, systemPrompt } : n));
    }, [markLocalEdit]);

    // undefined means the window follows the global "windows at rest" setting.
    const updateNodeVisibility = useCallback((id: string, visibility: WindowPreset | undefined) => {
        markLocalEdit();
        setNodes((prev) => prev.map(n => n.id === id ? { ...n, visibility } : n));
    }, [markLocalEdit]);

    const applyWindowPreset = useCallback((preset: WindowPreset) => {
        setWindowVisibility({ preset, custom: PRESETS[preset] });
    }, []);

    // Editing a row switches to Custom. It starts from whatever the rows currently show.
    const editWindowToggles = useCallback((patch: Partial<VisibilityToggles>) => {
        setWindowVisibility((prev) => {
            const base = prev.preset === 'custom' ? prev.custom : PRESETS[prev.preset];
            return { preset: 'custom', custom: { ...base, ...patch } };
        });
    }, []);

    const deleteNodeImmediately = useCallback((id: string) => {
        markLocalEdit();
        setNodes(prev => prev.filter(n => n.id !== id));
        setConnections(prev => prev.filter(c => c.fromId !== id && c.toId !== id));
    }, [markLocalEdit]);
    const deleteNode = useCallback((id: string) => {
        deleteNodeImmediately(id);
    }, [deleteNodeImmediately]);

    const addToContext = useCallback((text: string, sourceNodeId: string, image?: string) => {
        const normalizedText = text.trim();
        if (!normalizedText && !image) return;
        markLocalEdit();
        setContextBuffer(prev => [...prev, { id: uuidv4(), text: normalizedText || 'Context', sourceNodeId, image }]);
    }, [markLocalEdit]);

    const branchFromChatMessage = useCallback((nodeId: string, messageIndex: number) => {
        const node = nodes.find((entry) => entry.id === nodeId);
        if (!node || node.type !== 'chat') return;
        const targetMessage = node.messages[messageIndex];
        if (!targetMessage) return;

        const branchCount = connections.filter((connection) => connection.fromId === node.id).length;
        const branchScreenPoint = worldToScreen(
            node.x + node.width + 80,
            node.y + Math.min(branchCount, 5) * 120
        );
        const branchedNode = addNode('chat', branchScreenPoint.x, branchScreenPoint.y, node.id, targetMessage.text);
        const transcript = node.messages
            .slice(0, messageIndex + 1)
            .map((message) => `${message.role}: ${message.text}`)
            .join('\n\n');

        window.setTimeout(() => {
            markLocalEdit();
            setNodes((prev) => prev.map((entry) => entry.id === branchedNode.id ? {
                ...entry,
                initialPrompt: `\n\nContext:\n"${transcript}"`,
                hasInitialContext: true,
            } : entry));
        }, 100);

    }, [addNode, connections, markLocalEdit, nodes, worldToScreen]);

    const spawnChatsFromNode = useCallback((nodeId: string, specs: { title?: string; prompt: string }[]) => {
        const sourceNode = nodes.find((entry) => entry.id === nodeId);
        const toSpawn = specs.filter((spec) => spec.prompt.trim());
        // One vertical column to the right of the source, centred on the source's vertical midpoint.
        const columnGap = 40;
        const columnHeight = toSpawn.length * (CHAT_NODE_HEIGHT + columnGap) - columnGap;
        const sourceHeight = sourceNode?.height ?? CHAT_NODE_HEIGHT;
        const baseX = sourceNode ? sourceNode.x + sourceNode.width + 120 : 0;
        const baseY = sourceNode ? sourceNode.y + sourceHeight / 2 - columnHeight / 2 : 0;

        toSpawn.forEach((spec, index) => {
            const screenPoint = worldToScreen(baseX, baseY + index * (CHAT_NODE_HEIGHT + columnGap));
            addNode('chat', screenPoint.x, screenPoint.y, sourceNode?.id, undefined, {
                title: spec.title?.trim() || undefined,
                initialPrompt: spec.prompt.trim(),
                autoSend: true,
            });
        });
    }, [addNode, nodes, worldToScreen]);

    const removeFromContext = useCallback((id: string) => {
        markLocalEdit();
        setContextBuffer(prev => prev.filter(item => item.id !== id));
    }, [markLocalEdit]);

    const handleBranch = useCallback((nodeId: string, selection: string, type: 'expand' | 'custom', x: number = 0, y: number = 0, customPrompt?: string, useBuffer: boolean = false) => {
        const node = nodes.find(n => n.id === nodeId);

        let newX = x;
        let newY = y - 400; // Place above selection (since chat height is 500)

        if (node) {
            const childrenCount = connections.filter(c => c.fromId === node.id).length;
            const spacing = 500;
            const angle = (childrenCount * 40 - 20) * Math.PI / 180;

            // logic-space position
            const targetX = node.x + spacing * Math.cos(angle);
            const targetY = node.y + spacing * Math.sin(angle);

            // Convert to screen-space for addNode
            const screenPoint = worldToScreen(targetX, targetY);
            newX = screenPoint.x;
            newY = screenPoint.y;
        }

        const newNode = addNode('chat', newX, newY, node?.id, selection);

        setTimeout(() => {
            const prompt = type === 'expand'
                ? `elaborate : "${selection}"`
                : customPrompt || `Question about "${selection}": `;

            let fullPrompt = prompt;
            let hasAddedContext = false;
            let images: { data: string; mimeType: string; name: string }[] = [];
            if (useBuffer && contextBuffer.length > 0) {
                // Add extra newline before My Question as requested
                fullPrompt = `Using this specific context:\n${contextBuffer.map(i => `[CTX]: ${i.text}`).join('\n')}\n\n\n${prompt}`;
                images = contextBuffer
                    .filter(i => i.image)
                    .map(i => ({
                        data: i.image!,
                        mimeType: 'image/png',
                        name: 'drawing.png'
                    }));
                markLocalEdit();
                setContextBuffer([]);
                hasAddedContext = true;
            }

            setNodes(prev => prev.map(n => n.id === newNode.id ? {
                ...n,
                initialPrompt: fullPrompt,
                hasInitialContext: hasAddedContext,
                initialAttachments: images.length > 0 ? images : undefined,
                autoSend: type === 'expand' // Auto-send only for expand flow
            } : n));
        }, 100);
    }, [addNode, connections, contextBuffer, markLocalEdit, nodes, worldToScreen]);

    useEffect(() => {
        if (nodes.length === 0) {
            const timer = window.setTimeout(() => {
                const point = getNextSpawnScreenPoint('chat');
                addNode('chat', point.x, point.y);
            }, 0);
            return () => window.clearTimeout(timer);
        }
    }, [addNode, getNextSpawnScreenPoint, nodes.length]);

    useEffect(() => {
        const isTextEntryTarget = (target: EventTarget | null) =>
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            (target instanceof HTMLElement && target.isContentEditable);

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.code === 'Space' && !isTextEntryTarget(e.target)) {
                setIsSpacePanning(true);
                e.preventDefault();
                return;
            }

            if (isTextEntryTarget(e.target)) return;

            if ((e.metaKey || e.ctrlKey) && !e.altKey) {
                if (e.key === '=' || e.key === '+') {
                    e.preventDefault();
                    zoomIn();
                } else if (e.key === '-' || e.key === '_') {
                    e.preventDefault();
                    zoomOut();
                } else if (e.key === '0') {
                    e.preventDefault();
                    resetZoom();
                }
                return;
            }
            if (e.metaKey || e.ctrlKey || e.altKey) return;

            if (e.code === 'Digit1' || e.code === 'Numpad1') {
                const point = getNextSpawnScreenPoint('chat');
                addNode('chat', point.x, point.y);
                return;
            }
            if (e.code === 'Digit2' || e.code === 'Numpad2') {
                const point = getNextSpawnScreenPoint('note');
                addNode('note', point.x, point.y);
                return;
            }
            if (e.code === 'Digit3' || e.code === 'Numpad3') {
                const point = getNextSpawnScreenPoint('drawing');
                addNode('drawing', point.x, point.y);
                return;
            }
        };
        const handleKeyUp = (e: KeyboardEvent) => {
            if (e.code === 'Space') {
                setIsSpacePanning(false);
                return;
            }
        };
        const handleWindowBlur = () => {
            setIsSpacePanning(false);
        };
        window.addEventListener('keydown', handleKeyDown);
        window.addEventListener('keyup', handleKeyUp);
        window.addEventListener('blur', handleWindowBlur);
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('keyup', handleKeyUp);
            window.removeEventListener('blur', handleWindowBlur);
        };
    }, [addNode, getNextSpawnScreenPoint, zoomIn, zoomOut, resetZoom]);

    const dockButtonClass = clsx(
        "inline-flex h-8 items-center justify-center border text-xs font-medium leading-none tracking-wide transition-colors",
        showButtonLabels ? "gap-1.5 px-3" : "w-8 px-0",
        sharpEdges ? "rounded-none" : "rounded-lg",
        "border-border/80 bg-background/80 text-foreground hover:bg-secondary hover:border-border"
    );
    const dockSettingsButtonClass = clsx(
        "inline-flex h-8 items-center justify-center border text-xs font-medium leading-none transition-colors",
        showButtonLabels ? "gap-1.5 px-3" : "w-8 px-0",
        sharpEdges ? "rounded-none" : "rounded-lg",
        "border-border/80 bg-background/80 text-foreground hover:bg-secondary hover:border-border"
    );
    const dockSettingsWidthClass = "w-full max-w-[min(100vw-1.5rem,78rem)]";
    const dockContextWidthClass = "w-fit max-w-[min(100vw-1.5rem,74rem)]";
    const dockMenuWidthClass = "w-fit max-w-[calc(100vw-1.5rem)]";
    const dockContainerPositionClass = dockPosition === 'top'
        ? "top-3 pt-[max(env(safe-area-inset-top),0px)]"
        : "bottom-3 pb-[max(env(safe-area-inset-bottom),0px)]";
    const dockMenuOrderClass = dockPosition === 'top' ? 'order-1' : 'order-3';
    const dockContextOrderClass = 'order-2';
    const dockSettingsOrderClass = dockPosition === 'top' ? 'order-3' : 'order-1';
    const minimapPositionClass = dockPosition === 'bottom' ? 'bottom-[8.25rem]' : 'bottom-4';
    const panelRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius)]';
    const segmentRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius-md)]';
    const segmentButtonRadiusClass = sharpEdges ? 'rounded-none' : 'rounded-[var(--canvas-radius-sm)]';
    // What the settings rows show: the preset's values, or the custom values when Custom is selected.
    const shownWindowToggles = windowVisibility.preset === 'custom' ? windowVisibility.custom : PRESETS[windowVisibility.preset];
    const windowRows = [
        { key: 'background', label: 'Background', value: shownWindowToggles.background ? 'On' : 'Off', onToggle: () => editWindowToggles({ background: !shownWindowToggles.background }) },
        { key: 'border', label: 'Border', value: shownWindowToggles.border ? 'On' : 'Off', onToggle: () => editWindowToggles({ border: !shownWindowToggles.border }) },
        { key: 'title', label: 'Title', value: TRI_STATE_LABELS[shownWindowToggles.title], onToggle: () => editWindowToggles({ title: cycleTriState(shownWindowToggles.title) }) },
        { key: 'bubbles', label: 'Bubbles', value: shownWindowToggles.bubbles ? 'On' : 'Off', onToggle: () => editWindowToggles({ bubbles: !shownWindowToggles.bubbles }) },
        { key: 'inputBar', label: 'Input bar', value: TRI_STATE_LABELS[shownWindowToggles.inputBar], onToggle: () => editWindowToggles({ inputBar: cycleTriState(shownWindowToggles.inputBar) }) },
    ];
    const links = useMemo(() => buildConnectorLinks(nodes, connections), [nodes, connections]);
    const linkKey = useMemo(() => (
        nodes.map((node) => `${node.id}|${node.parentId ?? ''}|${node.x}|${node.y}|${node.width}|${node.height}`).join(';')
        + '#' + connections.map((connection) => `${connection.fromId}>${connection.toId}`).join(';')
    ), [nodes, connections]);
    // Ancestor chains per node, computed once per change to nodes or connections. Nodes without a parent are absent.
    const breadcrumbs = useMemo(() => {
        const byId = new Map(nodes.map((node) => [node.id, node]));
        const fallback = fallbackParentIds(connections);
        const chains = new Map<string, AncestorRef[]>();
        for (const node of nodes) {
            const chain = buildAncestorChain(node, byId, fallback);
            if (chain.length > 0) chains.set(node.id, chain);
        }
        return chains;
    }, [nodes, connections]);
    // A hover on a node that has since been deleted is ignored. React does not fire pointerleave for unmounted nodes.
    const activeHoverId = hoveredNodeId !== null && nodes.some((node) => node.id === hoveredNodeId) ? hoveredNodeId : null;
    // Only set while a node is hovered. Each node gets its own relation, so nodes never receive the hovered id.
    const relationById = useMemo(() => {
        if (activeHoverId === null) return null;
        const relations = new Map<string, NodeRelation>(nodes.map((node): [string, NodeRelation] => [node.id, 'dimmed']));
        relations.set(activeHoverId, 'self');
        for (const link of links) {
            if (link.parent.id === activeHoverId) relations.set(link.child.id, 'related');
            else if (link.child.id === activeHoverId) relations.set(link.parent.id, 'related');
        }
        return relations;
    }, [activeHoverId, links, nodes]);

    const renderedNodes = useMemo(() => (
        nodes.map((node) => {
            if (node.type === 'chat') {
                return (
                    <ChatNode
                        key={node.id}
                        node={node}
                        relation={relationById?.get(node.id)}
                        onHoverChange={(hovered) => setNodeHovered(node.id, hovered)}
                        onDragPreview={(x, y) => previewNodePosition(node.id, x, y)}
                        onDragEnd={(x, y) => commitNodePosition(node.id, x, y)}
                        updateMessages={(msgs) => updateNodeMessages(node.id, msgs)}
                        updateTitle={(title) => updateNodeTitle(node.id, title)}
                        updateSystemPrompt={(prompt) => updateNodeSystemPrompt(node.id, prompt)}
                        updateMemoryEntries={(entries) => updateNodeMemoryEntries(node.id, entries)}
                        onDelete={() => deleteNode(node.id)}
                        effectsEnabled={effectsEnabled}
                        sharpEdges={sharpEdges}
                        animationsEnabled={animationsEnabled}
                        markdownEnabled={markdownEnabled}
                        windowVisibility={windowVisibility}
                        onCycleVisibility={() => updateNodeVisibility(node.id, nextVisibilityOverride(node.visibility))}
                        onAddToContext={(text) => addToContext(text, node.id)}
                        onBranchFromMessage={(messageIndex) => branchFromChatMessage(node.id, messageIndex)}
                        onSpawnChats={(specs) => spawnChatsFromNode(node.id, specs)}
                        ancestors={breadcrumbs.get(node.id)}
                        onPanToNode={panToNode}
                        onMouseDown={() => bringToFront(node.id)}
                        zoom={zoom}
                    />
                );
            }
            if (node.type === 'note') {
                return (
                    <NoteNode
                        key={node.id}
                        node={node}
                        relation={relationById?.get(node.id)}
                        onHoverChange={(hovered) => setNodeHovered(node.id, hovered)}
                        onDragPreview={(x, y) => previewNodePosition(node.id, x, y)}
                        onDragEnd={(x, y) => commitNodePosition(node.id, x, y)}
                        updateContent={(content) => updateNodeContent(node.id, content)}
                        onDelete={() => deleteNode(node.id)}
                        effectsEnabled={effectsEnabled}
                        sharpEdges={sharpEdges}
                        onMouseDown={() => bringToFront(node.id)}
                        onAddToContext={addToContext}
                        zoom={zoom}
                        animationsEnabled={animationsEnabled}
                        windowVisibility={windowVisibility}
                        onCycleVisibility={() => updateNodeVisibility(node.id, nextVisibilityOverride(node.visibility))}
                    />
                );
            }
            if (node.type === 'drawing') {
                return (
                    <DrawingNode
                        key={node.id}
                        node={node}
                        relation={relationById?.get(node.id)}
                        onHoverChange={(hovered) => setNodeHovered(node.id, hovered)}
                        onDragPreview={(x, y) => previewNodePosition(node.id, x, y)}
                        onDragEnd={(x, y) => commitNodePosition(node.id, x, y)}
                        onDelete={() => deleteNode(node.id)}
                        effectsEnabled={effectsEnabled}
                        sharpEdges={sharpEdges}
                        onMouseDown={() => bringToFront(node.id)}
                        onAddToContext={addToContext}
                        zoom={zoom}
                        animationsEnabled={animationsEnabled}
                        windowVisibility={windowVisibility}
                        onCycleVisibility={() => updateNodeVisibility(node.id, nextVisibilityOverride(node.visibility))}
                    />
                );
            }
            return null;
        })
    ), [
        addToContext,
        animationsEnabled,
        markdownEnabled,
        branchFromChatMessage,
        spawnChatsFromNode,
        bringToFront,
        breadcrumbs,
        deleteNode,
        nodes,
        effectsEnabled,
        panToNode,
        relationById,
        setNodeHovered,
        sharpEdges,
        updateNodeContent,
        updateNodeMemoryEntries,
        updateNodeSystemPrompt,
        updateNodeTitle,
        updateNodeMessages,
        commitNodePosition,
        previewNodePosition,
        updateNodeVisibility,
        windowVisibility,
        zoom
    ]);

    const minimapDots = useMemo(() => (
        nodes.map((node) => (
            <div
                key={node.id}
                data-minimap-node={node.id}
                className={clsx("absolute border border-foreground/30", sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-min)]")}
                style={{
                    left: `${((node.x - WORLD_MIN_X) / WORLD_WIDTH) * 100}%`,
                    top: `${((node.y - WORLD_MIN_Y) / WORLD_HEIGHT) * 100}%`,
                    width: '4px',
                    height: '4px',
                    backgroundColor: node.color || "var(--primary)"
                }}
            />
        ))
    ), [nodes, sharpEdges]);

    const cssVars = {
        '--canvas-radius':`${sharpEdges ? 0 : cornerRadius}px`,
        '--canvas-radius-md': `${sharpEdges ? 0 : Math.max(0, cornerRadius - 4)}px`,
        '--canvas-radius-sm': `${sharpEdges ? 0 : Math.max(0, cornerRadius - 8)}px`,
        '--canvas-radius-xs': `${sharpEdges ? 0 : Math.max(0, cornerRadius - 10)}px`,
        '--canvas-radius-min': `${sharpEdges ? 0 : Math.max(0, Math.min(4, cornerRadius - 12))}px`
    } as React.CSSProperties;

    return (
        <div
            ref={canvasRef}
            className={clsx("canvas-area relative h-screen w-screen overflow-hidden font-sans", isPanning && "select-none")}
            onScroll={(e) => {
                // The canvas pans through its own offset. Any native scroll here (focus, scrollIntoView) would shift every node.
                if (e.currentTarget.scrollLeft !== 0) e.currentTarget.scrollLeft = 0;
                if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0;
            }}
            onPointerDownCapture={onPointerDownCapture}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={(e) => {
                if (e.target === canvasRef.current || (e.target as HTMLElement).classList.contains('canvas-area')) {
                    addNode('note', e.clientX, e.clientY);
                }
            }}
            style={{
                ...cssVars,
                cursor: isPanning ? 'grabbing' : (isSpacePanning || activeTool === 'hand' ? 'grab' : 'default'),
                ...(effectsEnabled
                    ? {
                        backgroundImage: `linear-gradient(var(--canvas-grid) 1px, transparent 1px), linear-gradient(90deg, var(--canvas-grid) 1px, transparent 1px)`,
                        backgroundPosition: `${offset.x}px ${offset.y}px`,
                        backgroundSize: `${gridResolution * 2 * zoom}px ${gridResolution * 2 * zoom}px`,
                    }
                    : {})
            }}
        >
            <div
                data-ui-overlay
                className="pointer-events-none fixed right-4 top-4 z-[2100] flex justify-end"
            >
                <div
                    className={clsx(
                        "pointer-events-auto flex items-center gap-2 border border-border/80 bg-card/90 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm backdrop-blur-sm",
                        sharpEdges ? "rounded-none" : "rounded-full"
                    )}
                >
                    <span>Local-only canvas on this browser/device</span>
                </div>
            </div>

            {/* Unified Dock UI */}
            <div data-ui-overlay className={clsx("pointer-events-none fixed left-0 right-0 z-[2000] flex flex-col items-center gap-2 px-3", dockContainerPositionClass)}>
                {showCanvasSettings && (
                    <div
                        className={clsx(
                            "pointer-events-auto relative z-[2200] border border-border/80 bg-card/95 text-foreground px-3.5 py-3 backdrop-blur-md shadow-lg",
                            dockSettingsWidthClass,
                            dockSettingsOrderClass,
                            panelRadiusClass
                        )}
                    >
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Theme</div>
                                <div className="text-[10px] opacity-70">Switch between dark and light mode.</div>
                            </div>
                            <button
                                className={clsx(
                                    "inline-flex h-9 min-w-24 self-start items-center justify-center gap-1.5 border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-3 text-[11px] font-semibold sm:min-w-28 sm:self-auto transition-colors",
                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                )}
                                onClick={toggleDarkMode}
                                title="Toggle dark mode"
                            >
                                {isDarkMode ? <Moon size={13} className="text-primary" /> : <Sun size={13} className="text-amber-500" />}
                                <span>{isDarkMode ? 'Dark' : 'Light'}</span>
                            </button>
                        </div>
                        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Effects</div>
                                <div className="text-[10px] opacity-70">Shadows, grid and blur.</div>
                            </div>
                            <button
                                className={clsx(
                                    "inline-flex h-9 min-w-24 self-start items-center justify-center border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-3 text-[11px] font-semibold sm:min-w-28 sm:self-auto transition-colors",
                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                )}
                                onClick={() => setEffectsEnabled((prev) => !prev)}
                                title="Toggle effects"
                            >
                                {effectsEnabled ? 'On' : 'Off'}
                            </button>
                        </div>
                        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Windows at rest</div>
                                <div className="text-[10px] opacity-70">How chat, note and drawing windows look when not hovered. Hover always shows everything.</div>
                            </div>
                            <div
                                role="radiogroup"
                                aria-label="Windows at rest"
                                className={clsx(
                                    "flex items-center gap-1 border border-border bg-card p-1",
                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                )}
                            >
                                {[...WINDOW_PRESETS, 'custom' as const].map((mode) => {
                                    const selected = windowVisibility.preset === mode;
                                    return (
                                        <button
                                            key={mode}
                                            type="button"
                                            role="radio"
                                            aria-checked={selected}
                                            className={clsx(
                                                "inline-flex h-8 flex-1 items-center justify-center px-2 text-[11px] font-semibold",
                                                sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]",
                                                selected ? "text-primary-foreground" : "text-foreground hover:bg-secondary"
                                            )}
                                            style={selected ? { backgroundColor: 'var(--primary)' } : { color: 'var(--foreground)' }}
                                            onClick={() => (mode === 'custom' ? editWindowToggles({}) : applyWindowPreset(mode))}
                                        >
                                            {PRESET_LABELS[mode]}
                                        </button>
                                    );
                                })}
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                {windowRows.map((row) => (
                                    <button
                                        key={row.key}
                                        type="button"
                                        className={clsx(
                                            "inline-flex h-8 items-center justify-between gap-2 border border-border/80 bg-background/80 px-2.5 text-[11px] font-semibold text-foreground hover:bg-secondary",
                                            sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                        )}
                                        onClick={row.onToggle}
                                        title={`Toggle ${row.label.toLowerCase()} at rest`}
                                    >
                                        <span className="opacity-80">{row.label}</span>
                                        <span>{row.value}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Snap to Grid</div>
                                <div className="text-[10px] opacity-70">Grid step: {gridResolution}px.</div>
                            </div>
                            <div className="flex items-center gap-2">
                                <button
                                    className={clsx(
                                    "inline-flex h-9 min-w-16 items-center justify-center border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-3 text-[11px] font-semibold hover:border-[color:var(--canvas-accent-70)]",
                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                )}
                                onClick={() => setSnapToGrid((prev) => !prev)}
                                title="Toggle snapping"
                                style={{ color: 'var(--foreground)' }}
                            >
                                {snapToGrid ? 'On' : 'Off'}
                            </button>
                                <input
                                    type="number"
                                    min={8}
                                    max={120}
                                    step={4}
                                    value={gridResolution}
                                    onChange={(e) => {
                                        const next = Number(e.target.value);
                                        if (!Number.isFinite(next)) return;
                                        setGridResolution(Math.max(8, Math.min(120, Math.round(next / 4) * 4)));
                                    }}
                                    className={clsx(
                                        "h-9 w-16 border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-2 text-[11px] font-semibold",
                                        sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                    )}
                                    style={{ color: 'var(--foreground)' }}
                                />
                            </div>
                        </div>
                        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Edge Mode</div>
                                <div className="text-[10px] opacity-70">Toggle wins first. Rounded uses the stored radius value below.</div>
                            </div>
                            <div className="flex items-center gap-2">
                                <label className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.08em] opacity-80">
                                    <span>Radius</span>
                                    <input
                                        type="number"
                                        min={0}
                                        max={32}
                                        step={1}
                                        value={cornerRadius}
                                        onChange={(e) => {
                                            const next = Number(e.target.value);
                                            if (!Number.isFinite(next)) return;
                                            setCornerRadius(Math.max(0, Math.min(32, Math.round(next))));
                                        }}
                                        className={clsx(
                                            "h-9 w-16 border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-2 text-[11px] font-semibold",
                                            sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                        )}
                                        style={{ color: 'var(--foreground)' }}
                                    />
                                </label>
                                <button
                                    className={clsx(
                                        "inline-flex h-9 min-w-24 self-start items-center justify-center border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-3 text-[11px] font-semibold hover:border-[color:var(--canvas-accent-70)] sm:min-w-28 sm:self-auto",
                                        sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                    )}
                                    onClick={() => setSharpEdges((prev) => !prev)}
                                    title="Toggle edge style"
                                    style={{ color: 'var(--foreground)' }}
                                >
                                    {sharpEdges ? 'Sharp' : 'Rounded'}
                                </button>
                            </div>
                        </div>
                        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Menu Position</div>
                                <div className="text-[10px] opacity-70">Place the dock at the top or bottom.</div>
                            </div>
                            <div className={clsx(
                                "flex h-10 items-center gap-1 border p-1",
                                sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]",
                                effectsEnabled
                                    ? "border-border bg-card"
                                    : "border-border bg-muted"
                            )}>
                                <button
                                    className={clsx(
                                        "inline-flex h-8 min-w-16 items-center justify-center px-3 text-[11px] font-semibold",
                                        sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]",
                                        dockPosition === 'top'
                                            ? "text-primary-foreground"
                                            : "text-foreground hover:bg-secondary"
                                    )}
                                    onClick={() => setDockPosition('top')}
                                    style={dockPosition === 'top' ? { backgroundColor: 'var(--primary)' } : { color: 'var(--foreground)' }}
                                >
                                    Top
                                </button>
                                <button
                                    className={clsx(
                                        "inline-flex h-8 min-w-16 items-center justify-center px-3 text-[11px] font-semibold",
                                        sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]",
                                        dockPosition === 'bottom'
                                            ? "text-primary-foreground"
                                            : "text-foreground hover:bg-secondary"
                                    )}
                                    onClick={() => setDockPosition('bottom')}
                                    style={dockPosition === 'bottom' ? { backgroundColor: 'var(--primary)' } : { color: 'var(--foreground)' }}
                                >
                                    Bottom
                                </button>
                            </div>
                        </div>
                        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Minimap</div>
                                <div className="text-[10px] opacity-70">Toggle the minimap overlay.</div>
                            </div>
                            <button
                                className={clsx(
                                    "inline-flex h-9 min-w-24 self-start items-center justify-center gap-1.5 border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-3 text-[11px] font-semibold hover:border-[color:var(--canvas-accent-70)] sm:min-w-28 sm:self-auto",
                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                )}
                                onClick={() => setShowMinimap((prev) => !prev)}
                                title="Toggle minimap"
                                style={{ color: 'var(--foreground)' }}
                            >
                                <MapIcon size={13} />
                                {showMinimap ? 'Shown' : 'Hidden'}
                            </button>
                        </div>
                        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Connection lines</div>
                                <div className="text-[10px] opacity-70">Curves from parent to child windows. Hover only draws the hovered window&apos;s curves.</div>
                            </div>
                            <div
                                role="radiogroup"
                                aria-label="Connection lines"
                                className={clsx(
                                    "flex h-10 items-center gap-1 border p-1",
                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]",
                                    "border-border bg-card"
                                )}
                            >
                                {([['show', 'Show'], ['hover', 'Hover only'], ['hide', 'Hide']] as const).map(([mode, label]) => (
                                    <button
                                        key={mode}
                                        type="button"
                                        role="radio"
                                        aria-checked={connectionLines === mode}
                                        className={clsx(
                                            "inline-flex h-8 min-w-16 items-center justify-center px-3 text-[11px] font-semibold",
                                            sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]",
                                            connectionLines === mode ? "text-primary-foreground" : "text-foreground hover:bg-secondary"
                                        )}
                                        style={connectionLines === mode ? { backgroundColor: 'var(--primary)' } : { color: 'var(--foreground)' }}
                                        onClick={() => setConnectionLines(mode)}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Button Labels</div>
                                <div className="text-[10px] opacity-70">Show or hide text labels in the top dock buttons.</div>
                            </div>
                            <button
                                className={clsx(
                                    "inline-flex h-9 min-w-24 self-start items-center justify-center gap-1.5 border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-3 text-[11px] font-semibold hover:border-[color:var(--canvas-accent-70)] sm:min-w-28 sm:self-auto",
                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                )}
                                onClick={() => setShowButtonLabels((prev) => !prev)}
                                title="Toggle button labels"
                                style={{ color: 'var(--foreground)' }}
                            >
                                {showButtonLabels ? 'Shown' : 'Hidden'}
                            </button>
                        </div>
                        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Animations</div>
                                <div className="text-[10px] opacity-70">Controls chat entrance motion and AI activity effects.</div>
                            </div>
                            <button
                                className={clsx(
                                    "inline-flex h-9 min-w-24 self-start items-center justify-center gap-1.5 border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-3 text-[11px] font-semibold hover:border-[color:var(--canvas-accent-70)] sm:min-w-28 sm:self-auto",
                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                )}
                                onClick={() => setAnimationsEnabled((prev) => !prev)}
                                title="Toggle animations"
                                style={{ color: 'var(--foreground)' }}
                            >
                                {animationsEnabled ? 'On' : 'Off'}
                            </button>
                        </div>
                        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Markdown</div>
                                <div className="text-[10px] opacity-70">Render formatting and let the AI use Markdown</div>
                            </div>
                            <button
                                className={clsx(
                                    "inline-flex h-9 min-w-24 self-start items-center justify-center gap-1.5 border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-3 text-[11px] font-semibold hover:border-[color:var(--canvas-accent-70)] sm:min-w-28 sm:self-auto",
                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                )}
                                onClick={() => setMarkdownEnabled((prev) => !prev)}
                                title="Toggle Markdown rendering and formatting"
                                style={{ color: 'var(--foreground)' }}
                            >
                                {markdownEnabled ? 'On' : 'Off'}
                            </button>
                        </div>
                        <div className="mt-3 flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold">Colour</div>
                                <div className="text-[10px] opacity-70">Accent, text, and background colors.</div>
                            </div>
                            <div className="flex items-center gap-2 overflow-x-auto whitespace-nowrap">
                                <ColorSettingInput
                                    label="Accent"
                                    title="Accent color"
                                    seed="accent"
                                    value={resolvedSeeds.accent}
                                    sharpEdges={sharpEdges}
                                    onPreview={previewThemeSeed}
                                    onCommit={commitThemeSeed}
                                />
                                <ColorSettingInput
                                    label="Text"
                                    title="Foreground / Text color"
                                    seed="text"
                                    value={resolvedSeeds.text}
                                    sharpEdges={sharpEdges}
                                    onPreview={previewThemeSeed}
                                    onCommit={commitThemeSeed}
                                />
                                <ColorSettingInput
                                    label="BG"
                                    title="Background color"
                                    seed="background"
                                    value={resolvedSeeds.background}
                                    sharpEdges={sharpEdges}
                                    onPreview={previewThemeSeed}
                                    onCommit={commitThemeSeed}
                                />
                                <button
                                    type="button"
                                    onClick={() => {
                                        setAccentColor(LIGHT_DEFAULTS.accent);
                                        setTextColor(LIGHT_DEFAULTS.text);
                                        setSurfaceColor(LIGHT_DEFAULTS.background);
                                    }}
                                    className={clsx(
                                        "inline-flex h-9 items-center justify-center border border-border/80 bg-background/80 text-foreground hover:bg-secondary px-2.5 text-[10px] font-semibold uppercase tracking-[0.08em] transition-colors",
                                        sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]"
                                    )}
                                    title="Reset colours to the defaults for this mode"
                                >
                                    Reset colours
                                </button>
                                <div className="flex items-center gap-1" aria-label="Palette preview">
                                    {['--background', '--card', '--foreground', '--primary', '--secondary', '--muted', '--border', '--destructive', '--success', '--warning', '--chart-2', '--chart-3', '--msg-memory-req-bg', '--msg-memory-res-bg'].map((name) => (
                                        <span
                                            key={name}
                                            title={name}
                                            className="h-4 w-4 shrink-0 border border-border/60"
                                            style={{ backgroundColor: `var(${name})` }}
                                        />
                                    ))}
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Context Buffer: moved above control bar */}
                {contextBuffer.length > 0 && (
                    <div
                        className={clsx(
                            "pointer-events-auto border px-3 py-2.5",
                            dockContextWidthClass,
                            dockContextOrderClass,
                            panelRadiusClass,
                            effectsEnabled
                                ? "border-border"
                                : "border-border bg-muted",
                            effectsEnabled && "shadow-[0_8px_20px_color-mix(in_oklab,var(--foreground)_15%,transparent)]"
                        )}
                        style={effectsEnabled ? { backgroundColor: 'var(--card)', color: 'var(--foreground)' } : undefined}
                    >
                        <div className="flex items-center gap-2">
                            <span className="shrink-0 px-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Context:</span>
                            <div className="hover-scroll-x flex max-w-[min(62vw,42rem)] items-center gap-2 overflow-x-auto pb-0.5">
                                {contextBuffer.map(item => {
                                    const words = item.text.trim().split(/\s+/).filter(w => w.length > 0);
                                    const firstWords = words.slice(0, 2).join(' ');
                                    const lastWords = words.slice(-2).join(' ');
                                    const display = words.length > 4
                                        ? `${firstWords} ... ${lastWords}`
                                        : item.text;
                                    return (
                                        <button
                                            key={item.id}
                                            onClick={() => removeFromContext(item.id)}
                                            className={clsx(
                                                "flex h-8 shrink-0 items-center gap-1 border px-2.5 text-[11px] hover:border-destructive/40 hover:text-destructive hover:line-through",
                                                sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]",
                                                effectsEnabled
                                                    ? "border-border bg-card text-foreground"
                                                    : "border-border/80 bg-card text-foreground"
                                            )}
                                            title="Click to remove"
                                        >
                                            <span className="font-medium">{display}</span>
                                            {item.image && (
                                                <span className={clsx(
                                                    "inline-flex items-center gap-1 border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.08em]",
                                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-xs)]",
                                                    effectsEnabled ? "border-foreground/20 bg-card/80" : "border-border bg-card/70"
                                                )}>
                                                    <ImageIcon size={10} style={{ color: 'var(--primary)' }} />
                                                    Img
                                                </span>
                                            )}
                                        </button>
                                    );
                                })}
                            </div>
                            <button
                                onClick={() => {
                                    markLocalEdit();
                                    setContextBuffer([]);
                                }}
                                className={clsx(
                                    "inline-flex h-8 shrink-0 items-center border px-2.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-destructive hover:bg-destructive/10",
                                    sharpEdges ? "rounded-none" : "rounded-[var(--canvas-radius-sm)]",
                                    effectsEnabled
                                        ? "border-destructive/30 bg-card"
                                        : "border-destructive/30 bg-card"
                                )}
                            >
                                Clear
                            </button>
                        </div>
                    </div>
                )}

                <div
                    className={clsx(
                        "pointer-events-auto relative z-[2100]",
                        dockMenuWidthClass,
                        dockMenuOrderClass,
                        effectsEnabled
                            ? ["border border-border/80 bg-card/95 px-2.5 py-1.5 shadow-md backdrop-blur-sm", panelRadiusClass]
                            : "px-0 py-0"
                    )}
                >
                    <div className="hover-scroll-x overflow-x-auto whitespace-nowrap">
                        <div className="flex w-max items-center justify-center gap-2" style={{ WebkitOverflowScrolling: 'touch', touchAction: 'pan-x' }}>
                            {effectsEnabled && (
                                <div className={clsx(
                                    "inline-flex h-8 items-center gap-1.5 border border-border/80 bg-background/80 px-2.5 text-xs font-semibold tracking-wider text-foreground",
                                    sharpEdges ? "rounded-none" : "rounded-lg"
                                )}>
                                    <MapIcon size={14} />
                                    RabbitHoleAI
                                </div>
                            )}
                            <div className={clsx(
                            "flex h-10 items-center gap-1 border p-1",
                            segmentRadiusClass,
                            effectsEnabled
                                ? "border-border bg-card"
                                : "border-transparent bg-transparent"
                            )}>
                            <button
                                className={clsx(
                                    "inline-flex h-8 items-center justify-center text-[11px] font-semibold",
                                    showButtonLabels ? "min-w-16 gap-1.5 px-3" : "w-8 px-0",
                                    segmentButtonRadiusClass,
                                    activeTool === 'select'
                                        ? ""
                                        : "text-foreground hover:bg-secondary"
                                )}
                                onClick={() => setActiveTool('select')}
                                title="Select mode"
                                style={activeTool === 'select' ? { backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' } : { color: 'var(--foreground)' }}
                            >
                                <MousePointer2 size={13} />
                                {showButtonLabels && <span>Select</span>}
                            </button>
                            <button
                                className={clsx(
                                    "inline-flex h-8 items-center justify-center text-[11px] font-semibold",
                                    showButtonLabels ? "min-w-16 gap-1.5 px-3" : "w-8 px-0",
                                    segmentButtonRadiusClass,
                                    activeTool === 'hand'
                                        ? ""
                                        : "text-foreground hover:bg-secondary"
                                )}
                                onClick={() => setActiveTool('hand')}
                                title="Hand mode"
                                style={activeTool === 'hand' ? { backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' } : { color: 'var(--foreground)' }}
                            >
                                <Hand size={13} />
                                {showButtonLabels && <span>Pan</span>}
                            </button>
                        </div>

                            <button
                                className={dockButtonClass}
                                onClick={() => {
                                    const point = getNextSpawnScreenPoint('chat');
                                    const newNode = addNode('chat', point.x, point.y);
                                    if (contextBuffer.length > 0) {
                                        const contextText = contextBuffer.map((item) => item.text).join('\n\n');
                                        const images = contextBuffer
                                            .filter((item) => item.image)
                                            .map((item) => ({
                                                data: item.image!,
                                                mimeType: 'image/png',
                                                name: 'drawing.png'
                                            }));

                                        setTimeout(() => {
                                            markLocalEdit();
                                            setNodes((prev) => prev.map((node) => node.id === newNode.id ? {
                                                ...node,
                                                initialPrompt: `\n\nContext:\n${contextText}`,
                                                hasInitialContext: true,
                                                initialAttachments: images
                                            } : node));
                                            setContextBuffer([]);
                                        }, 100);
                                    }
                                }}
                                title="New Chat (1)"
                                style={{ color: 'var(--foreground)' }}
                            >
                                <MessageSquare size={13} />
                                {showButtonLabels && <span>New Chat</span>}
                            </button>
                            <button
                                className={dockButtonClass}
                                onClick={() => {
                                    const point = getNextSpawnScreenPoint('note');
                                    addNode('note', point.x, point.y);
                                }}
                                title="New Note (2)"
                                style={{ color: 'var(--foreground)' }}
                            >
                                <StickyNote size={13} />
                                {showButtonLabels && <span>New Note</span>}
                            </button>
                            <button
                                className={dockButtonClass}
                                onClick={() => {
                                    const point = getNextSpawnScreenPoint('drawing');
                                    addNode('drawing', point.x, point.y);
                                }}
                                title="New Drawing (3)"
                                style={{ color: 'var(--foreground)' }}
                            >
                                <Pencil size={13} />
                                {showButtonLabels && <span>New Drawing</span>}
                            </button>
                            <button
                                className={dockSettingsButtonClass}
                                onClick={() => setShowCanvasSettings((prev) => !prev)}
                                title="Canvas settings"
                                style={{ color: 'var(--foreground)' }}
                            >
                                <Settings2 size={13} />
                                {showButtonLabels && <span>Settings</span>}
                            </button>
                            <button
                                className={dockButtonClass}
                                onClick={() => {
                                    alert('Shortcuts:\n1 = New Chat\n2 = New Note\n3 = New Drawing\nHold Space + Drag = Pan\nCtrl/Cmd + Wheel or Pinch = Zoom\nCtrl/Cmd + / - = Zoom in / out\nCtrl/Cmd + 0 = Reset zoom');
                                }}
                                title="Help & Shortcuts"
                                style={{ color: 'var(--foreground)' }}
                            >
                                <Keyboard size={13} />
                                {showButtonLabels && <span>Shortcuts</span>}
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            {showMinimap && (
                <div className={clsx(
                    "fixed right-4 z-[1000] hidden h-32 w-44 overflow-hidden border p-3 backdrop-blur-xl md:block",
                    minimapPositionClass,
                    effectsEnabled
                        ? (isMinimapHovered || isMinimapDragging ? "opacity-100" : "opacity-78")
                        : "opacity-95",
                    effectsEnabled
                        ? "border-white/30 shadow-[0_16px_40px_rgba(33,36,41,0.18)]"
                        : (isMinimapHovered || isMinimapDragging
                            ? "border-border bg-secondary/90 shadow-none"
                            : "border-transparent bg-secondary/70 shadow-none"),
                    sharpEdges ? "rounded-none" : "rounded-[28px]"
                )}
                    data-ui-overlay
                    ref={minimapRef}
                    onPointerDown={onMinimapPointerDown}
                    onPointerMove={onMinimapPointerMove}
                    onPointerUp={onMinimapPointerUp}
                    onPointerCancel={onMinimapPointerUp}
                    onPointerEnter={() => setIsMinimapHovered(true)}
                    onPointerLeave={() => setIsMinimapHovered(false)}
                    style={{
                        backgroundColor: effectsEnabled ? "var(--canvas-glass)" : undefined,
                        touchAction: 'none',
                    }}
                >
                    <div
                        className={clsx(
                            "pointer-events-none absolute inset-0",
                            sharpEdges ? "rounded-none" : "rounded-[28px]"
                        )}
                        style={{
                            background: effectsEnabled
                                ? `radial-gradient(circle at 32% 28%, color-mix(in oklab, var(--card) 42%, transparent), transparent 38%), radial-gradient(circle at 70% 72%, color-mix(in oklab, var(--primary) 12%, transparent), transparent 45%)`
                                : undefined,
                        }}
                    />
                    <div className="relative h-full w-full">
                        {minimapDots}
                        <div
                            className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full"
                            style={{
                                left: `${((((-offset.x + window.innerWidth / 2) / zoom) - WORLD_MIN_X) / WORLD_WIDTH) * 100}%`,
                                top: `${((((-offset.y + window.innerHeight / 2) / zoom) - WORLD_MIN_Y) / WORLD_HEIGHT) * 100}%`,
                                width: '30px',
                                height: '30px',
                                background: `radial-gradient(circle, color-mix(in oklab, var(--primary) 25%, transparent) 0%, color-mix(in oklab, var(--primary) 14%, transparent) 45%, color-mix(in oklab, var(--primary) 6%, transparent) 70%, transparent 100%)`,
                                filter: 'blur(2px)',
                                boxShadow: `0 0 22px color-mix(in oklab, var(--primary) 19%, transparent)`,
                            }}
                        />
                    </div>
                </div>
            )}

            <div
                data-ui-overlay
                className={clsx(
                    "fixed left-4 z-[1000] hidden items-center gap-1 border border-border/80 bg-card/90 p-1 text-foreground shadow-sm backdrop-blur-sm md:flex",
                    minimapPositionClass,
                    sharpEdges ? "rounded-none" : "rounded-full"
                )}
            >
                <button
                    type="button"
                    onClick={zoomOut}
                    title="Zoom out (Ctrl/Cmd -)"
                    aria-label="Zoom out"
                    className={clsx("inline-flex h-7 w-7 items-center justify-center hover:bg-secondary", sharpEdges ? "rounded-none" : "rounded-full")}
                >
                    <ZoomOut size={14} />
                </button>
                <button
                    type="button"
                    onClick={resetZoom}
                    title="Reset zoom to 100% (Ctrl/Cmd 0)"
                    className={clsx("inline-flex h-7 w-14 items-center justify-center text-[11px] font-semibold tabular-nums hover:bg-secondary", sharpEdges ? "rounded-none" : "rounded-full")}
                >
                    {Math.round(zoom * 100)}%
                </button>
                <button
                    type="button"
                    onClick={zoomIn}
                    title="Zoom in (Ctrl/Cmd +)"
                    aria-label="Zoom in"
                    className={clsx("inline-flex h-7 w-7 items-center justify-center hover:bg-secondary", sharpEdges ? "rounded-none" : "rounded-full")}
                >
                    <ZoomIn size={14} />
                </button>
            </div>

            {/* Global Selection Menu */}
            {globalSelection && (
                <SelectionMenu
                    x={globalSelection.x}
                    y={globalSelection.y}
                    sharpEdges={sharpEdges}
                    onExpand={() => {
                        handleBranch(globalSelection.nodeId, globalSelection.text, 'expand', globalSelection.x, globalSelection.y, undefined, true);
                        setGlobalSelection(null);
                    }}
                    onAddToContext={() => {
                        addToContext(globalSelection.text, globalSelection.nodeId);
                        setGlobalSelection(null);
                    }}
                    onClose={() => setGlobalSelection(null)}
                />
            )}

            <div
                className="absolute inset-0"
                style={{
                    transform: isZooming
                        ? `translate3d(${offset.x}px, ${offset.y}px, 0px) scale(${zoom})`
                        : `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
                    transformOrigin: '0 0',
                    willChange: isZooming ? 'transform' : 'auto',
                    transition: isPanAnimating ? 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)' : undefined,
                }}
            >
                {connectionLines !== 'hide' && (
                    <ConnectorLayer
                        links={links}
                        linkKey={linkKey}
                        hoveredId={activeHoverId}
                        animate={animationsEnabled}
                        scope={connectionLines === 'show' ? 'all' : 'hovered'}
                    />
                )}
                {renderedNodes}
            </div>
            <a
                href="https://anuragjha.me"
                target="_blank"
                rel="author"
                className="fixed bottom-3 right-4 z-[999] text-[11px] text-muted-foreground hover:text-foreground font-mono transition-colors"
            >
                by Anurag Jha
            </a>
        </div>
    );
};
