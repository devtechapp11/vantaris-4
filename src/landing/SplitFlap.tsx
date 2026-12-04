import { useEffect, useRef, useState } from 'react'

/**
 * Indicateur d'étage à palettes (Solari). Le tambour ne tourne QUE vers l'avant :
 * 01→02 = 1 palette, 03→MD = 1 palette, MD→01 = 3 palettes (la descente « coûte » et s'entend).
 * DOM (pas WebGL) : lisible par les lecteurs d'écran, net à toutes les tailles.
 */
export type Floor = '01' | '02' | '03' | 'MD'
const DRUM: readonly string[] = ['01', '02', '03', 'MD', '', '']
const FLAP_MS = 90
const LABEL: Record<Floor, string> = { '01': 'Floor 01 · Analyst', '02': 'Floor 02 · Associate', '03': 'Floor 03 · Vice President', MD: 'Rooftop · Managing Director' }

type Props = { floor: Floor; onFlap?: () => void }

export function SplitFlap({ floor, onFlap }: Props) {
  const [index, setIndex] = useState(() => DRUM.indexOf(floor))
  const [flip, setFlip] = useState(0) // clé qui relance l'animation CSS d'une palette
  const indexRef = useRef(index)
  const onFlapRef = useRef(onFlap)
  useEffect(() => {
    onFlapRef.current = onFlap
  })

  useEffect(() => {
    const target = DRUM.indexOf(floor)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      indexRef.current = target
      setIndex(target)
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const step = () => {
      if (indexRef.current === target) return
      indexRef.current = (indexRef.current + 1) % DRUM.length
      setIndex(indexRef.current)
      setFlip((f) => f + 1)
      onFlapRef.current?.()
      timer = setTimeout(step, FLAP_MS)
    }
    step()
    return () => clearTimeout(timer)
  }, [floor])

  return (
    <div className="split-flap" role="status" aria-live="polite">
      <span className="visually-hidden">{LABEL[floor]}</span>
      <span className="split-flap__card" aria-hidden="true" key={flip}>
        {DRUM[index]}
      </span>
    </div>
  )
}

let clickBuffer: AudioBuffer | null = null

/** Clic de palette synthétisé : bruit filtré passe-bande ~3 kHz, 12 ms. Aucun fichier audio. */
export function flapClick(ctx: AudioContext, out: AudioNode) {
  if (!clickBuffer || clickBuffer.sampleRate !== ctx.sampleRate) {
    const len = Math.floor(ctx.sampleRate * 0.012)
    clickBuffer = ctx.createBuffer(1, len, ctx.sampleRate)
    const data = clickBuffer.getChannelData(0)
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3)
  }
  const src = ctx.createBufferSource()
  src.buffer = clickBuffer
  src.playbackRate.value = 0.94 + Math.random() * 0.12 // chaque palette sonne un peu différemment
  const band = ctx.createBiquadFilter()
  band.type = 'bandpass'
  band.frequency.value = 3000
  band.Q.value = 1.2
  const gain = ctx.createGain()
  gain.gain.value = 0.35
  src.connect(band).connect(gain).connect(out)
  src.start()
}
