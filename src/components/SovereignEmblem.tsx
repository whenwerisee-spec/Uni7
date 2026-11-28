import React, { useId } from 'react';

export const CANONICAL_UNIFIED7_EMBLEM_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-labelledby="title"><title id="title">UNIFIED7</title><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#101B2A"/><stop offset="1" stop-color="#080D14"/></linearGradient><linearGradient id="gold" x1="0" y1="0" x2=".9" y2="1"><stop stop-color="#F4D98B"/><stop offset=".48" stop-color="#D6AD55"/><stop offset="1" stop-color="#9B702A"/></linearGradient></defs><rect x="24" y="24" width="464" height="464" rx="104" fill="url(#bg)" stroke="url(#gold)" stroke-width="12"/><path d="M155 142l25-48 44 34 32-56 32 56 44-34 25 48" fill="none" stroke="url(#gold)" stroke-width="17" stroke-linecap="round" stroke-linejoin="round"/><path d="M146 171h220" stroke="url(#gold)" stroke-width="10" stroke-linecap="round"/><text x="256" y="330" text-anchor="middle" fill="#F2F5F8" font-family="Arial,sans-serif" font-size="146" font-weight="700" letter-spacing="-10">U7</text><path d="M150 370h212" stroke="url(#gold)" stroke-width="8" stroke-linecap="round"/><text x="256" y="414" text-anchor="middle" fill="#D6AD55" font-family="Arial,sans-serif" font-size="26" font-weight="700" letter-spacing="8">UNIFIED</text></svg>`;

export async function computeEmblemSha256(): Promise<string> {
  const bytes = new TextEncoder().encode(CANONICAL_UNIFIED7_EMBLEM_SVG);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function downloadMintableEmblemSvg(): void {
  const blob = new Blob([CANONICAL_UNIFIED7_EMBLEM_SVG], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'unified7-crowned-u7-emblem.svg';
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadMintableEmblemMetadata(sha256: string, ownerName = 'Marcel Laframboise'): void {
  const metadata = {
    name: 'UNIFIED7 Crowned U7 Sovereign Emblem',
    symbol: 'U7',
    description: 'Your Wealth. Your Control. Our Technology.',
    owner: ownerName,
    palette: {
      obsidianBlack: '#080D14',
      midnightNavy: '#101B2A',
      sovereignGold: '#D6AD55',
      sovereignGoldHighlight: '#F4D98B',
      platinum: '#F2F5F8',
    },
    image_data: CANONICAL_UNIFIED7_EMBLEM_SVG,
    svg_sha256: sha256,
    standard: 'ERC-721 / On-Chain SVG Collectible Ready',
  };
  const blob = new Blob([JSON.stringify(metadata, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'unified7-emblem-mint-metadata.json';
  a.click();
  URL.revokeObjectURL(url);
}

interface SovereignEmblemProps {
  size?: number;
  className?: string;
}

export const SovereignEmblem: React.FC<SovereignEmblemProps> = ({ size = 40, className = '' }) => {
  const uid = useId().replace(/:/g, '');
  const bgId = `u7-bg-${uid}`;
  const goldId = `u7-gold-${uid}`;
  const titleId = `u7-title-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      width={size}
      height={size}
      role="img"
      aria-labelledby={titleId}
      className={className}
    >
      <title id={titleId}>UNIFIED7</title>
      <defs>
        <linearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#101B2A" />
          <stop offset="1" stopColor="#080D14" />
        </linearGradient>
        <linearGradient id={goldId} x1="0" y1="0" x2=".9" y2="1">
          <stop stopColor="#F4D98B" />
          <stop offset=".48" stopColor="#D6AD55" />
          <stop offset="1" stopColor="#9B702A" />
        </linearGradient>
      </defs>
      <rect x="24" y="24" width="464" height="464" rx="104" fill={`url(#${bgId})`} stroke={`url(#${goldId})`} strokeWidth="12" />
      <path
        d="M155 142l25-48 44 34 32-56 32 56 44-34 25 48"
        fill="none"
        stroke={`url(#${goldId})`}
        strokeWidth="17"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M146 171h220" stroke={`url(#${goldId})`} strokeWidth="10" strokeLinecap="round" />
      <text
        x="256"
        y="330"
        textAnchor="middle"
        fill="#F2F5F8"
        fontFamily="Arial,sans-serif"
        fontSize="146"
        fontWeight="700"
        letterSpacing="-10"
      >
        U7
      </text>
      <path d="M150 370h212" stroke={`url(#${goldId})`} strokeWidth="8" strokeLinecap="round" />
      <text
        x="256"
        y="414"
        textAnchor="middle"
        fill="#D6AD55"
        fontFamily="Arial,sans-serif"
        fontSize="26"
        fontWeight="700"
        letterSpacing="8"
      >
        UNIFIED
      </text>
    </svg>
  );
};
