import { useEffect, useState, type ReactNode } from 'react';

interface StudyPackMarkdownProps {
  markdown: string;
  storageKey: string;
  onProgressChange?: (checkedCount: number, totalCount: number) => void;
}

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={`b_${idx++}`} style={{ color: '#EDF3F0' }}>
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={`c_${idx++}`} className="ds-pack-code">
          {token.slice(1, -1)}
        </code>
      );
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

export function StudyPackMarkdown({ markdown, storageKey, onProgressChange }: StudyPackMarkdownProps) {
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem(storageKey);
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(storageKey);
      setCheckedMap(raw ? (JSON.parse(raw) as Record<string, boolean>) : {});
    } catch {
      setCheckedMap({});
    }
  }, [storageKey]);

  const lines = markdown.split(/\r?\n/);

  const toggleItem = (key: string) => {
    setCheckedMap((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  };

  let checkableCount = 0;
  let checkedCount = 0;
  const nodes: ReactNode[] = [];

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line) {
      nodes.push(<div key={`sp_${idx}`} style={{ height: 6 }} />);
      return;
    }
    if (/^---+$/.test(line)) {
      nodes.push(<hr key={`hr_${idx}`} className="ds-pack-hr" />);
      return;
    }
    if (/^###\s+/.test(line)) {
      nodes.push(
        <div key={`h3_${idx}`} className="ds-pack-h3">
          {renderInline(line.replace(/^###\s+/, ''))}
        </div>
      );
      return;
    }
    if (/^##\s+/.test(line)) {
      nodes.push(
        <div key={`h2_${idx}`} className="ds-pack-h2">
          {renderInline(line.replace(/^##\s+/, ''))}
        </div>
      );
      return;
    }
    if (/^#\s+/.test(line)) {
      nodes.push(
        <div key={`h1_${idx}`} className="ds-pack-h1">
          {renderInline(line.replace(/^#\s+/, ''))}
        </div>
      );
      return;
    }

    const checkboxMatch = line.match(/^[-*]\s*\[([ xX])\]\s+(.*)$/);
    const bulletMatch = line.match(/^[-*]\s+(.*)$/);
    const numMatch = line.match(/^(\d+)[.)]\s+(.*)$/);

    if (checkboxMatch || bulletMatch || numMatch) {
      const itemText = checkboxMatch
        ? checkboxMatch[2]
        : bulletMatch
          ? bulletMatch[1]
          : numMatch![2];
      const itemKey = `item_${idx}`;
      const isChecked = Boolean(checkedMap[itemKey]);
      checkableCount++;
      if (isChecked) checkedCount++;
      nodes.push(
        <label
          key={itemKey}
          className={`ds-pack-check-item ${isChecked ? 'checked' : ''}`}
        >
          <input
            type="checkbox"
            checked={isChecked}
            onChange={() => toggleItem(itemKey)}
            style={{ marginTop: 3, flexShrink: 0, accentColor: '#2DD48A', cursor: 'pointer' }}
          />
          <span>
            {numMatch && (
              <span className="ds-mono" style={{ color: '#FF733E', marginRight: 5, fontSize: '0.76rem' }}>
                {numMatch[1]}.
              </span>
            )}
            {renderInline(itemText)}
          </span>
        </label>
      );
      return;
    }

    if (line.startsWith('> ')) {
      nodes.push(
        <div key={`q_${idx}`} className="ds-pack-quote">
          {renderInline(line.slice(2))}
        </div>
      );
      return;
    }

    nodes.push(
      <p key={`p_${idx}`} className="ds-pack-p">
        {renderInline(line)}
      </p>
    );
  });

  useEffect(() => {
    onProgressChange?.(checkedCount, checkableCount);
  }, [checkedCount, checkableCount, onProgressChange]);

  return (
    <div className="ds-pack-reader">
      {checkableCount > 0 && (
        <div className="ds-pack-progress-row">
          <span className="ds-meta-line" style={{ fontSize: '0.72rem' }}>
            In-page checklist: <strong style={{ color: '#2DD48A' }}>{checkedCount}</strong>/{checkableCount} done
          </span>
          <div className="ds-progress-track" style={{ flex: 1, maxWidth: 160, margin: 0 }}>
            <div
              className="ds-progress-fill"
              style={{
                width: `${checkableCount > 0 ? Math.round((checkedCount / checkableCount) * 100) : 0}%`,
                background: 'linear-gradient(90deg, #FF733E, #2DD48A)',
              }}
            />
          </div>
        </div>
      )}
      <div className="ds-pack-body">{nodes}</div>
    </div>
  );
}
