import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;
const base = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  viewBox: "0 0 24 24",
  "aria-hidden": true,
} as const;

export const SpeakerIcon = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M11 5 6 9H2v6h4l5 4z" />
    <path d="M15.5 8.5a5 5 0 0 1 0 7" />
    <path d="M19 5a10 10 0 0 1 0 14" />
  </svg>
);

export const HeadphonesIcon = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="M3 14v-2a9 9 0 0 1 18 0v2" />
    <path d="M21 16a2 2 0 0 1-2 2h-1v-6h1a2 2 0 0 1 2 2zM3 16a2 2 0 0 0 2 2h1v-6H5a2 2 0 0 0-2 2z" />
  </svg>
);

export const HeadphonesOffIcon = (p: IconProps) => (
  <svg {...base} {...p}>
    <path d="m2 2 20 20" />
    <path d="M3 14v-2a9 9 0 0 1 14.5-7.1M21 12v2" />
    <path d="M21 16a2 2 0 0 1-2 2h-1v-4M3 16a2 2 0 0 0 2 2h1v-6H5a2 2 0 0 0-2 2z" />
  </svg>
);
