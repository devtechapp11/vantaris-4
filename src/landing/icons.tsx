import type { SVGProps } from 'react'

/** The landing's own icons: 1.5 px stroke, square caps, currentColor. Never the → ★ ✓ characters. */
type P = SVGProps<SVGSVGElement> & { size?: number }
const base = (size: number) => ({
  width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.5, strokeLinecap: 'square' as const, strokeLinejoin: 'miter' as const, 'aria-hidden': true,
})

export const ArrowIcon = ({ size = 16, ...p }: P) => (
  <svg {...base(size)} {...p}><path d="M4 12h15M13 6l6 6-6 6" /></svg>
)
export const StarIcon = ({ size = 16, ...p }: P) => (
  <svg {...base(size)} {...p}><path d="M12 3.5l2.6 5.6 6 .6-4.5 4 1.3 6-5.4-3.1-5.4 3.1 1.3-6-4.5-4 6-.6z" /></svg>
)
export const CheckIcon = ({ size = 16, ...p }: P) => (
  <svg {...base(size)} {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
)
export const CrosshairIcon = ({ size = 16, ...p }: P) => (
  <svg {...base(size)} {...p}><circle cx="12" cy="12" r="7" /><path d="M12 2v5M12 17v5M2 12h5M17 12h5" /></svg>
)
export const ChronoIcon = ({ size = 16, ...p }: P) => (
  <svg {...base(size)} {...p}><circle cx="12" cy="13.5" r="7.5" /><path d="M12 9.5v4.5l3 2M9.5 2.5h5M12 2.5V6" /></svg>
)
