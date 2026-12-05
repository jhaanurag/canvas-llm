'use client';

import React, { useRef, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import type { Options as KatexOptions } from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { clsx } from 'clsx';
import { Check, Copy } from 'lucide-react';

// No rehype-raw: raw HTML in model output is skipped, never injected.
const REMARK_PLUGINS = [remarkGfm, remarkMath];
// rehype-katex catches TeX errors itself and renders the source inline in red, so a bad
// formula never throws mid-stream. strict: 'ignore' keeps partial streamed TeX from logging warnings.
const REHYPE_PLUGINS: Array<[typeof rehypeKatex, KatexOptions]> = [
    [rehypeKatex, { strict: 'ignore' }],
];

// Rewrites model math delimiters into the forms remark-math understands.
// Fenced code blocks and inline code spans are left untouched.
export function normalizeMathDelimiters(src: string): string {
    const out: string[] = [];
    let prose: string[] = [];
    let fence: { char: string; len: number } | null = null;
    const flush = () => {
        if (prose.length) out.push(normalizeProse(prose.join('\n')));
        prose = [];
    };
    for (const line of src.split('\n')) {
        if (fence) {
            out.push(line);
            const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
            if (close && close[1][0] === fence.char && close[1].length >= fence.len) fence = null;
            continue;
        }
        const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
            flush();
            fence = { char: open[1][0], len: open[1].length };
            out.push(line);
            continue;
        }
        prose.push(line);
    }
    flush();
    return out.join('\n');
}

function normalizeProse(text: string): string {
    // Hide inline code spans behind placeholders so nothing inside them is rewritten.
    const codeSpans: string[] = [];
    let t = text.replace(/(`+)[\s\S]*?(?<!`)\1(?!`)/g, (m) => {
        codeSpans.push(m);
        return `\u0000${codeSpans.length - 1}\u0000`;
    });

    // \( x \)  ->  $x$
    t = t.replace(/\\\(([^\n]+?)\\\)/g, (_, m: string) => `$${m}$`);
    // \[ x \]  ->  $$ on its own line, x, $$ on its own line
    t = t.replace(/\\\[([\s\S]*?)\\\]/g, (match, m: string) => (m.trim() ? `\n$$\n${m.trim()}\n$$\n` : match));
    // $5 and $10  ->  \$5 and \$10. remark-math pairs these as math, so when two $ on a line each
    // sit right before a digit, treat both as currency. $2^n$ (no digit-led second $) is untouched.
    t = t.replace(/(^|[^$\\\n])\$(?=\d)([^$\n]*?)\$(?=\d)/g, (_, pre: string, mid: string) => `${pre}\\$${mid}\\$`);
    // $a$$b$  ->  $a$ $b$ (two inline spans with no space; remark-math would read $$ as display).
    // The captured prefix character and the no-newline classes keep $$ lines and display blocks out of it.
    for (let i = 0; i < 10; i++) {
        const next = t.replace(
            /(^|[^$\\\n])\$([^$\n]+)\$\$([^$\n]+)\$/g,
            (_, pre: string, a: string, b: string) => `${pre}$${a}$ $${b}$`,
        );
        if (next === t) break;
        t = next;
    }

    return t.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codeSpans[Number(i)]);
}

const CodeBlock = ({ children }: { children?: React.ReactNode }) => {
    const preRef = useRef<HTMLPreElement>(null);
    const [copied, setCopied] = useState(false);

    const copy = async () => {
        const text = preRef.current?.textContent ?? '';
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        } catch {
            // Clipboard can be unavailable (insecure context, permissions); fail silently.
        }
    };

    return (
        <div className="group relative my-1.5">
            <pre
                ref={preRef}
                className="overflow-x-auto whitespace-pre break-normal rounded-[var(--canvas-radius-xs)] border border-border bg-muted px-2.5 py-2 font-mono text-[11px] leading-snug [&_code]:bg-transparent [&_code]:p-0"
            >
                {children}
            </pre>
            <button
                type="button"
                onClick={copy}
                aria-label="Copy code"
                title="Copy"
                className="absolute right-1 top-1 flex size-6 select-none items-center justify-center rounded-[var(--canvas-radius-xs)] bg-transparent text-muted-foreground opacity-60 transition-opacity hover:bg-background/60 hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                {copied ? <Check size={12} /> : <Copy size={12} />}
            </button>
        </div>
    );
};

const components: Components = {
    h1: ({ children }) => <h1 className="mt-2 mb-1 text-sm font-bold">{children}</h1>,
    h2: ({ children }) => <h2 className="mt-2 mb-1 text-xs font-bold">{children}</h2>,
    h3: ({ children }) => <h3 className="mt-1.5 mb-0.5 text-xs font-bold">{children}</h3>,
    h4: ({ children }) => <h4 className="mt-1.5 mb-0.5 text-xs font-semibold">{children}</h4>,
    h5: ({ children }) => <h5 className="mt-1 mb-0.5 text-xs font-semibold">{children}</h5>,
    h6: ({ children }) => <h6 className="mt-1 mb-0.5 text-xs font-semibold text-muted-foreground">{children}</h6>,
    p: ({ children }) => <p className="my-1">{children}</p>,
    strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
    em: ({ children }) => <em className="italic">{children}</em>,
    del: ({ children }) => <del className="line-through opacity-80">{children}</del>,
    ul: ({ children, className }) => (
        <ul className={clsx(
            "my-1 space-y-0.5 marker:text-muted-foreground",
            className?.includes('contains-task-list') ? "list-none pl-0" : "list-disc pl-4"
        )}>
            {children}
        </ul>
    ),
    ol: ({ children }) => <ol className="my-1 list-decimal space-y-0.5 pl-4 marker:text-muted-foreground">{children}</ol>,
    li: ({ children, className }) => (
        <li className={clsx("pl-0.5", className?.includes('task-list-item') && "list-none")}>{children}</li>
    ),
    input: ({ checked }) => (
        <input
            type="checkbox"
            checked={!!checked}
            disabled
            readOnly
            className="mr-1.5 align-[-1px]"
            style={{ accentColor: 'var(--node-accent)' }}
        />
    ),
    a: ({ href, children }) => (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all font-medium underline underline-offset-2 hover:opacity-80"
            style={{ color: 'var(--node-accent)' }}
        >
            {children}
        </a>
    ),
    // Images are shown as links, not auto-loaded, so model output cannot fetch remote URLs on its own.
    img: ({ src, alt }) => (
        <a
            href={typeof src === 'string' ? src : undefined}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all underline underline-offset-2"
            style={{ color: 'var(--node-accent)' }}
        >
            {alt || 'image'}
        </a>
    ),
    blockquote: ({ children }) => (
        <blockquote className="my-1.5 border-l-2 border-border pl-2.5 text-muted-foreground">{children}</blockquote>
    ),
    hr: () => <hr className="my-2 border-0 border-t border-border" />,
    pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
    code: ({ children }) => (
        <code className="break-words rounded bg-muted px-1 py-px font-mono text-[0.9em]">{children}</code>
    ),
    table: ({ children }) => (
        <div className="my-1.5 max-w-full overflow-x-auto rounded-[var(--canvas-radius-xs)] border border-border">
            <table className="min-w-full border-collapse text-[11px]">{children}</table>
        </div>
    ),
    thead: ({ children }) => <thead className="bg-muted">{children}</thead>,
    th: ({ children }) => <th className="border-b border-border px-2 py-1 text-left align-top font-semibold">{children}</th>,
    td: ({ children }) => <td className="border-t border-border px-2 py-1 align-top">{children}</td>,
};

const MarkdownMessageComponent = ({ text }: { text: string }) => (
    <div className="break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_.katex-display]:my-1.5 [&_.katex-display]:max-w-full [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden">
        <Markdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={components} skipHtml>
            {normalizeMathDelimiters(text)}
        </Markdown>
    </div>
);

export const MarkdownMessage = React.memo(MarkdownMessageComponent);
