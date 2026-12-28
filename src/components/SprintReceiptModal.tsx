import { useState } from 'react';
import { Download, Copy, Check, X, ShieldCheck } from 'lucide-react';
import type { VerificationMode } from '../shared/models.ts';
import { formatMmSs } from '../shared/presenters.ts';

export interface SprintReceiptData {
  taskName: string;
  blocker: string;
  actualDurationSec: number;
  plannedDurationSec: number;
  stepsVerified: number;
  stepsSelfChecked: number;
  stepsTotal: number;
  verificationMode: VerificationMode;
  outcome: string;
  createdAt: string;
  proctorEnabled?: boolean;
  integrityScore?: number;
  proctorViolations?: number;
  proctorFlagged?: boolean;
}

interface SprintReceiptModalProps {
  receipt: SprintReceiptData;
  onClose: () => void;
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, Math.max(0, lines[maxLines - 1].length - 1))}…`;
  }
  return lines;
}

function drawReceiptPng(receipt: SprintReceiptData): string {
  const width = 960;
  const height = 540;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Background
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, '#0D1110');
  bg.addColorStop(0.6, '#141B18');
  bg.addColorStop(1, '#1A2320');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Subtle accent glow
  const glow = ctx.createRadialGradient(width - 140, 60, 20, width - 140, 60, 340);
  glow.addColorStop(0, 'rgba(255, 115, 62, 0.22)');
  glow.addColorStop(1, 'rgba(255, 115, 62, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  // Outer card frame
  ctx.strokeStyle = 'rgba(237, 243, 240, 0.13)';
  ctx.lineWidth = 2;
  ctx.roundRect(36, 36, width - 72, height - 72, 22);
  ctx.stroke();

  // Brand mark
  const logoGrad = ctx.createLinearGradient(72, 68, 118, 114);
  logoGrad.addColorStop(0, '#FF733E');
  logoGrad.addColorStop(1, '#FF733E');
  ctx.fillStyle = logoGrad;
  ctx.roundRect(72, 68, 46, 46, 11);
  ctx.fill();
  ctx.fillStyle = '#0D1110';
  ctx.font = 'bold 20px Syne, Inter, system-ui, sans-serif';
  ctx.fillText('DS', 81, 98);

  ctx.fillStyle = '#EDF3F0';
  ctx.font = '700 22px Inter, system-ui, sans-serif';
  ctx.fillText('DoneSprint · Verified Sprint Receipt', 132, 90);
  ctx.fillStyle = '#8FA69B';
  ctx.font = '500 14px Inter, system-ui, sans-serif';
  ctx.fillText(
    `${receipt.verificationMode === 'strict' ? 'Strict Proof Mode' : 'Flexible Mode'}  ·  ${new Date(receipt.createdAt).toLocaleDateString()}`,
    132,
    112
  );

  ctx.fillStyle = receipt.proctorEnabled && receipt.proctorFlagged ? '#FCD34D' : '#2DD48A';
  ctx.font = '600 14px Inter, system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(
    receipt.proctorEnabled
      ? `PROCTORED · ${receipt.integrityScore ?? 100}% INTEGRITY`
      : 'VERIFIED SESSION',
    width - 72,
    95
  );
  ctx.textAlign = 'left';

  // Hairline divider
  ctx.strokeStyle = 'rgba(237, 243, 240, 0.13)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(72, 140);
  ctx.lineTo(width - 72, 140);
  ctx.stroke();

  // Task title
  ctx.fillStyle = '#8FA69B';
  ctx.font = '600 13px Inter, system-ui, sans-serif';
  ctx.fillText('TASK COMPLETED', 72, 178);

  ctx.fillStyle = '#EDF3F0';
  ctx.font = '700 28px Inter, system-ui, sans-serif';
  const lines = wrapCanvasText(ctx, receipt.taskName, width - 144, 2);
  lines.forEach((line, i) => ctx.fillText(line, 72, 218 + i * 36));

  // Stats row
  const statsY = 308;
  const openSteps = Math.max(0, receipt.stepsTotal - receipt.stepsVerified - receipt.stepsSelfChecked);
  const cols = [
    { label: 'FOCUSED TIME', value: `${formatMmSs(receipt.actualDurationSec)} / ${formatMmSs(receipt.plannedDurationSec)}`, color: '#EDF3F0' },
    { label: 'PROOF-VERIFIED', value: `${receipt.stepsVerified} / ${receipt.stepsTotal}`, color: '#2DD48A' },
    { label: 'SELF-CHECKED', value: String(receipt.stepsSelfChecked), color: '#FCD34D' },
    { label: 'STILL OPEN', value: String(openSteps), color: '#A8BBB2' },
  ];

  const colW = (width - 144) / 4;
  cols.forEach((c, idx) => {
    const x = 72 + idx * colW;
    ctx.fillStyle = '#8FA69B';
    ctx.font = '600 12px Inter, system-ui, sans-serif';
    ctx.fillText(c.label, x, statsY);
    ctx.fillStyle = c.color;
    ctx.font = '700 32px monospace';
    ctx.fillText(c.value, x, statsY + 40);
  });

  // Footer divider
  ctx.strokeStyle = 'rgba(237, 243, 240, 0.13)';
  ctx.beginPath();
  ctx.moveTo(72, 398);
  ctx.lineTo(width - 72, 398);
  ctx.stroke();

  ctx.fillStyle = '#A8BBB2';
  ctx.font = '500 16px Inter, system-ui, sans-serif';
  ctx.fillText(`Blocker beaten: ${receipt.blocker}`, 72, 434);
  ctx.fillStyle = '#8FA69B';
  ctx.font = '500 14px Inter, system-ui, sans-serif';
  ctx.fillText(
    receipt.proctorEnabled
      ? `Outcome: ${receipt.outcome}  ·  Warnings: ${receipt.proctorViolations ?? 0}`
      : `Outcome: ${receipt.outcome}`,
    72,
    462
  );

  ctx.textAlign = 'right';
  ctx.fillStyle = '#FF733E';
  ctx.font = '600 14px Inter, system-ui, sans-serif';
  ctx.fillText('Built with Sarvam AI · #SarvamYearEndHackathon', width - 72, 462);
  ctx.textAlign = 'left';

  return canvas.toDataURL('image/png');
}

export function SprintReceiptModal({ receipt, onClose }: SprintReceiptModalProps) {
  const [copied, setCopied] = useState(false);

  const openSteps = Math.max(0, receipt.stepsTotal - receipt.stepsVerified - receipt.stepsSelfChecked);
  const shareText = [
    `Just finished a ${formatMmSs(receipt.actualDurationSec)} DoneSprint Focus Sprint on "${receipt.taskName}"!`,
    `Proof-verified: ${receipt.stepsVerified}/${receipt.stepsTotal} steps (${receipt.stepsSelfChecked} self-checked, ${openSteps} open) · Beat "${receipt.blocker}".`,
    `Built with @SarvamForDevs #SarvamYearEndHackathon`,
  ].join('\n');

  const handleDownloadPng = () => {
    const dataUrl = drawReceiptPng(receipt);
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `donesprint-receipt-${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleCopyCaption = async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // ignore clipboard errors in restricted frames
    }
  };

  return (
    <div className="ds-modal-backdrop" onClick={onClose}>
      <div className="ds-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="ds-spacer-between" style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldCheck size={18} color="#2DD48A" />
            <h3 className="ds-card-title" style={{ margin: 0 }}>
              Verified Sprint Receipt
            </h3>
          </div>
          <button type="button" className="ds-icon-btn" onClick={onClose} aria-label="Close receipt">
            <X size={18} />
          </button>
        </div>

        <div className="ds-receipt-preview">
          <div className="ds-spacer-between" style={{ marginBottom: 10 }}>
            <span className="ds-meta-line" style={{ color: '#FF733E', fontWeight: 600 }}>
              DoneSprint · {receipt.verificationMode === 'strict' ? 'Strict Proof' : 'Flexible'}
            </span>
            <span className="ds-meta-line">{new Date(receipt.createdAt).toLocaleDateString()}</span>
          </div>

          <div style={{ fontSize: '1.08rem', fontWeight: 700, color: '#EDF3F0', marginBottom: 14, lineHeight: 1.38 }}>
            {receipt.taskName}
          </div>

          <div className="ds-receipt-stats">
            <div>
              <div className="ds-kpi-label" style={{ fontSize: '0.67rem' }}>Focused</div>
              <div className="ds-mono" style={{ fontSize: '1.15rem', fontWeight: 700, color: '#EDF3F0', marginTop: 2 }}>
                {formatMmSs(receipt.actualDurationSec)}
              </div>
            </div>
            <div>
              <div className="ds-kpi-label" style={{ fontSize: '0.67rem' }}>Verified</div>
              <div className="ds-mono" style={{ fontSize: '1.15rem', fontWeight: 700, color: '#2DD48A', marginTop: 2 }}>
                {receipt.stepsVerified}/{receipt.stepsTotal}
              </div>
            </div>
            <div>
              <div className="ds-kpi-label" style={{ fontSize: '0.67rem' }}>Self-checked</div>
              <div className="ds-mono" style={{ fontSize: '1.15rem', fontWeight: 700, color: '#FCD34D', marginTop: 2 }}>
                {receipt.stepsSelfChecked}
              </div>
            </div>
            <div>
              <div className="ds-kpi-label" style={{ fontSize: '0.67rem' }}>Open</div>
              <div className="ds-mono" style={{ fontSize: '1.15rem', fontWeight: 700, color: '#A8BBB2', marginTop: 2 }}>
                {openSteps}
              </div>
            </div>
          </div>

          <div className="ds-meta-line" style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid rgba(237, 243, 240, 0.13)' }}>
            Blocker: <strong style={{ color: '#CAD6D0' }}>{receipt.blocker}</strong> · Outcome: {receipt.outcome}
            {receipt.proctorEnabled && (
              <>
                {' '}
                · Proctored Integrity:{' '}
                <strong style={{ color: (receipt.integrityScore ?? 100) >= 80 ? '#2DD48A' : '#FCD34D' }}>
                  {receipt.integrityScore ?? 100}%
                </strong>{' '}
                ({receipt.proctorViolations ?? 0} warning{(receipt.proctorViolations ?? 0) === 1 ? '' : 's'})
              </>
            )}
          </div>
        </div>

        <div className="ds-row" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
          <button type="button" className="ds-btn ds-btn-secondary" onClick={handleCopyCaption}>
            {copied ? <Check size={14} color="#2DD48A" /> : <Copy size={14} />}
            {copied ? 'Caption Copied' : 'Copy Post Caption'}
          </button>
          <button type="button" className="ds-btn ds-btn-primary" onClick={handleDownloadPng}>
            <Download size={14} /> Download PNG Card
          </button>
        </div>
      </div>
    </div>
  );
}
