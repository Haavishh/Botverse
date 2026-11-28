import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';

interface MarkdownRendererProps {
  content: string;
}

function isSafeHref(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-[#1c1d21] dark:text-[#f2f3f5]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="rounded px-1.5 py-0.5 font-mono text-[0.84em] bg-[#eae7df] text-[#1c1d21] dark:bg-[#22252e] dark:text-[#dfe3ec]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch && isSafeHref(linkMatch[2])) {
        nodes.push(
          <a
            key={key++}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#325dc8] dark:text-[#7da4f8] underline underline-offset-2 hover:opacity-85"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard blocked
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-[#e2dfd7] bg-[#f2f0ea] dark:border-[#272a33] dark:bg-[#101115]">
      <div className="flex items-center justify-between border-b border-[#e2dfd7] px-3 py-1.5 text-xs text-[#626570] dark:border-[#22252e] dark:text-[#8c919e]">
        <span className="font-mono">{language || 'text'}</span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={`Copy ${language || 'code'} snippet`}
          className="inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium text-[#4a4d57] transition-colors hover:bg-[#e5e2d9] hover:text-[#1c1d21] dark:text-[#a6abb8] dark:hover:bg-[#1e2129] dark:hover:text-[#e4e5e9]"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-[#16a34a]" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[13px] leading-relaxed text-[#1c1d21] dark:text-[#dde1ea]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownRenderer({ content }: MarkdownRendererProps) {
  const blocks: ReactNode[] = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let blockKey = 0;

  const pushProse = (segment: string) => {
    const lines = segment.split(/\r?\n/);
    let listItems: string[] = [];

    const flushList = () => {
      if (listItems.length === 0) return;
      blocks.push(
        <ul key={blockKey++} className="my-2 list-disc space-y-1 pl-5 text-[14.5px] leading-relaxed">
          {listItems.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>,
      );
      listItems = [];
    };

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      if (!line.trim()) {
        flushList();
        continue;
      }
      const listMatch = line.match(/^\s*[-*]\s+(.+)$/);
      if (listMatch) {
        listItems.push(listMatch[1]);
        continue;
      }
      flushList();

      const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const sizeClass =
          level === 1 ? 'text-base font-semibold mt-4 mb-1.5' : level === 2 ? 'text-[15px] font-semibold mt-3.5 mb-1' : 'text-sm font-semibold mt-3 mb-1';
        blocks.push(
          <h4 key={blockKey++} className={`${sizeClass} text-[#1c1d21] dark:text-[#f0f1f4]`}>
            {renderInline(headingMatch[2])}
          </h4>,
        );
        continue;
      }

      blocks.push(
        <p key={blockKey++} className="my-1.5 text-[14.5px] leading-[1.65] text-[#272930] dark:text-[#d9dce3]">
          {renderInline(line)}
        </p>,
      );
    }
    flushList();
  };

  while ((match = fenceRegex.exec(content)) !== null) {
    if (match.index > lastIndex) {
      pushProse(content.slice(lastIndex, match.index));
    }
    blocks.push(<CodeBlock key={blockKey++} language={match[1]} code={match[2].replace(/\n$/, '')} />);
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < content.length) {
    pushProse(content.slice(lastIndex));
  }

  return <div className="min-w-0 break-words">{blocks}</div>;
}
