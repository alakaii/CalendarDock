import { useEffect, useRef, useCallback } from 'react'

export const FRAME_W  = 160
export const FRAME_H  = 120
export const FRAME_PX = FRAME_W * FRAME_H   // 19,200

// Exponential-moving-average smoothing factor for the adaptive background.
// Frames are processed at ~4 fps, so the background's time constant is
// τ = 1/(BG_ALPHA·fps). At 0.008 that's ≈ 31 s: a *lasting* scene change
// (sun angle, auto-exposure, lighting drift) is folded into the reference
// over roughly 30–60 s and stops registering as motion, while a person
// moving through frame still spikes the score long before they blend in.
// Anything much larger (e.g. 0.02 ≈ 12 s) absorbs real motion too quickly;
// much smaller drifts back toward the old static-reference failure mode.
export const BG_ALPHA = 0.008

// Catch-up alpha used for a short burst after a global lighting/exposure event.
// 0.35 at ~4 fps drains ~99% of the residual in 8 frames (~2 s), so the
// detector is trustworthy again seconds after a dawn auto-exposure step instead
// of tens of seconds later at the normal 31 s time constant.
export const BG_ALPHA_FAST  = 0.35
export const BURST_FRAMES   = 8

// A webcam's auto-exposure/auto-gain does not drift smoothly: around dawn it
// steps, and the WHOLE frame changes brightness between two consecutive frames.
// These constants define what counts as such a global event.
//   - MEAN_STEP / MEAN_STEP_REL: how far the frame mean may move in a single
//     frame before we suspect the sensor rather than the room. At 4 fps a real
//     lighting *drift* (sunrise) moves the mean by well under one gray level
//     per frame, so 8 levels (or 6% for bright scenes, where sensor gain steps
//     are proportional) is far above natural drift and far below an exposure
//     step or a light switch.
//   - GLOBAL_RAW_COVERAGE: a mean step only counts as global if the *raw*
//     (uncorrected) diff also lights up more than half the frame. A person is
//     a local change — even a close-up body fills maybe 10–20% of a wide-angle
//     160x120 frame — so this conjunction keeps a person from ever being
//     mistaken for an exposure event just because they shifted the mean.
//   - FLAT_COVERAGE / FLAT_STD: the belt-and-braces rule. If the corrected diff
//     still covers ~everything AND is spatially flat (low standard deviation),
//     it is a uniform brightness change by definition, not a person.
const MEAN_STEP           = 8
const MEAN_STEP_REL       = 0.06
const GLOBAL_RAW_COVERAGE = 0.5
const FLAT_COVERAGE       = 0.85
const FLAT_STD            = 1.0      // multiples of pixelNoise

// Gain correction is only trustworthy when both means are comfortably above
// zero. Below this the ratio is dominated by sensor noise (a mean of 3 vs 5 is
// a "67% gain step" that means nothing), so we fall back to an offset-only
// correction, which stays numerically stable all the way down to a black room.
const MIN_MEAN_FOR_GAIN = 16
const GAIN_MIN          = 0.5
const GAIN_MAX          = 2.0

export interface MotionDetectorOptions {
  enabled:    boolean
  fps:        number
  threshold:  number       // 0.0–1.0 coverage fraction
  pixelNoise: number       // per-pixel diff floor (0–255)
  onMotion:   () => void
  onFrame?:   (score: number, luminance: number, result?: ScoreResult) => void
}

/**
 * Per-detector state. Bundled into an object (rather than module-level
 * variables) because the settings screen's calibration meter and the live
 * CameraWatcher each run their own independent instance of the detector.
 */
export interface DetectorState {
  bg:        Float32Array  // adaptive background, always fed the RAW frame
  prevMean:  number        // mean of the previous frame, for the global-change guard
  burst:     number        // frames of fast background adaptation still owed
}

export interface ScoreResult {
  score:        number     // coverage fraction the detector acts on (0 while suppressed)
  globalChange: boolean    // this frame was an exposure / lighting event
  meanGray:     number     // mean luminance of this frame (0–255)
  prevMean:     number     // mean luminance of the previous frame (0–255)
}

function meanOf(buf: Uint8Array | Float32Array): number {
  let sum = 0
  for (let i = 0; i < buf.length; i++) sum += buf[i]
  return sum / buf.length
}

/**
 * Seed a fresh detector from the first observed frame, so the very first
 * comparison is against itself and scores ~0. (A stored empty-room snapshot is
 * deliberately NOT used: it goes stale as lighting drifts, which made the score
 * start high and slowly decay over the EMA time constant. The background
 * self-adapts, so seeding from the current frame is both simpler and correct.)
 * Float32 is required for the background — integer rounding at this low alpha
 * would freeze the running average.
 */
export function seedDetector(gray: Uint8Array): DetectorState {
  const bg = new Float32Array(gray.length)
  for (let i = 0; i < gray.length; i++) bg[i] = gray[i]
  return { bg, prevMean: meanOf(gray), burst: 0 }
}

/**
 * Diff a grayscale frame against the adaptive background, then fold the frame
 * into that background (EMA update, in place). Returns the coverage score —
 * the fraction of pixels that differ by more than `pixelNoise` — plus whether
 * the frame looked like a global lighting event. Shared by the live detector
 * and the calibration/test UI so both use identical math.
 *
 * Brightness-change immunity, in three layers:
 *
 *  1. The background is compared *after* being rescaled to this frame's mean,
 *     so a whole-frame brightness change cancels and only LOCAL changes score.
 *     Exposure changes are mostly multiplicative (sensor gain), and a pure
 *     offset correction would leave a residual that grows with pixel
 *     brightness: a x1.3 gain on a mean-60 scene leaves 0 error at 60 but +45
 *     at a 210-level highlight, which alone can clear pixelNoise across every
 *     bright region. So we scale by the ratio of means, which is exact for a
 *     pure gain step and still mean-matched (hence offset-correct) for a pure
 *     additive step. Gain-with-extra-offset was rejected: two free parameters
 *     fitted from one statistic each frame makes the correction chase real
 *     motion, and the residual it would remove is already below pixelNoise.
 *  2. Below MIN_MEAN_FOR_GAIN we switch to offset-only, because a ratio of two
 *     near-zero means is noise. The ratio is also clamped either way.
 *  3. If the frame nonetheless looks globally changed (see the constants
 *     above), the score is forced to 0 for that frame and the background is
 *     given a short burst of fast adaptation. A light switched on in an empty
 *     room therefore never counts as occupancy on its own; a person who walked
 *     in and switched it on is picked up by their own movement in the frames
 *     that follow, once the burst has re-baselined the scene.
 *
 * The background itself is always updated with the RAW frame, so it keeps
 * tracking absolute brightness exactly as before.
 */
export function scoreAndUpdate(gray: Uint8Array, state: DetectorState, pixelNoise: number): ScoreResult {
  const bg  = state.bg
  const n   = bg.length

  const meanGray = meanOf(gray)
  const meanBg   = meanOf(bg)
  const prevMean = state.prevMean

  // Layer 1/2: pick the correction that is numerically robust at this light level.
  const useGain = meanGray >= MIN_MEAN_FOR_GAIN && meanBg >= MIN_MEAN_FOR_GAIN
  const gain    = useGain
    ? Math.min(GAIN_MAX, Math.max(GAIN_MIN, meanGray / meanBg))
    : 1
  const offset  = useGain ? 0 : meanGray - meanBg

  let changed    = 0
  let rawChanged = 0
  let dSum       = 0
  let dSqSum     = 0

  for (let i = 0; i < n; i++) {
    const raw = gray[i] - bg[i]
    if (raw > pixelNoise || raw < -pixelNoise) rawChanged++

    const d = gray[i] - (bg[i] * gain + offset)
    if (d > pixelNoise || d < -pixelNoise) changed++
    dSum   += d
    dSqSum += d * d
  }

  const coverage = changed / n
  const dMean    = dSum / n
  const dVar     = Math.max(0, dSqSum / n - dMean * dMean)
  const dStd     = Math.sqrt(dVar)

  // Layer 3: global-change guard. The mean step is measured frame-to-frame (not
  // against the background) on purpose: a slow dawn ramp leaves the lagging EMA
  // background tens of gray levels behind and would trip a frame-to-background
  // test permanently, while frame-to-frame it is a fraction of a level.
  const jump    = Math.abs(meanGray - prevMean)
  const jumpRel = jump / Math.max(1, prevMean)
  const stepped = (jump > MEAN_STEP || jumpRel > MEAN_STEP_REL) && rawChanged / n > GLOBAL_RAW_COVERAGE
  const flat    = coverage > FLAT_COVERAGE && dStd < FLAT_STD * pixelNoise
  const globalChange = stepped || flat

  if (globalChange) state.burst = BURST_FRAMES

  // Motion is not reported for the event frame *or* the catch-up burst that
  // follows it. While the background is still re-baselining there is a real
  // residual (measured at ~7% coverage on the frame after a light switch),
  // which is inside a person's own footprint and therefore not separable from
  // one. Two seconds of deliberate blindness is cheap: the dayMode switch
  // needs motionSustainSeconds (6 s by default) of continuous motion anyway,
  // so a person who walks in exactly as the exposure steps is still picked up,
  // just a couple of frames later.
  const suppressed = globalChange || state.burst > 0

  const alpha = state.burst > 0 ? BG_ALPHA_FAST : BG_ALPHA
  if (state.burst > 0) state.burst--
  for (let i = 0; i < n; i++) bg[i] += alpha * (gray[i] - bg[i])

  state.prevMean = meanGray

  return {
    score: suppressed ? 0 : coverage,
    globalChange,
    meanGray,
    prevMean,
  }
}

export function useMotionDetector(opts: MotionDetectorOptions): void {
  const optsRef     = useRef(opts)
  optsRef.current   = opts

  const videoRef    = useRef<HTMLVideoElement | null>(null)
  const canvasRef   = useRef<HTMLCanvasElement | null>(null)
  const stateRef    = useRef<DetectorState | null>(null)
  const timerRef    = useRef<ReturnType<typeof setTimeout> | null>(null)
  const streamRef   = useRef<MediaStream | null>(null)
  const cooldownRef = useRef(false)
  const activeRef   = useRef(false)

  const processFrame = useCallback(() => {
    const o      = optsRef.current
    const video  = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || video.readyState < 2) return

    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return

    ctx.drawImage(video, 0, 0, FRAME_W, FRAME_H)
    const rgba = ctx.getImageData(0, 0, FRAME_W, FRAME_H).data

    // Convert to grayscale + compute luminance
    const gray = new Uint8Array(FRAME_PX)
    let lumSum = 0
    for (let i = 0; i < FRAME_PX; i++) {
      const v = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2])
      gray[i] = v
      lumSum += v
    }
    const luminance = lumSum / FRAME_PX / 255

    // Adaptive background: seed on the first observed frame, then
    // diff-and-update every frame. Because the reference tracks the scene, only
    // *changes relative to the recent past* score — lighting drift no longer
    // counts as permanent motion the way a frozen static reference did.
    if (!stateRef.current) stateRef.current = seedDetector(gray)
    const result = scoreAndUpdate(gray, stateRef.current, o.pixelNoise)
    const score  = result.score

    o.onFrame?.(score, luminance, result)

    if (score > o.threshold && !cooldownRef.current) {
      cooldownRef.current = true
      o.onMotion()
      // 10-second cooldown before re-triggering
      setTimeout(() => { cooldownRef.current = false }, 10_000)
    }
  }, [])

  // Self-scheduling loop — reads fps from ref so rate changes take effect without restarts
  const scheduleNext = useCallback(() => {
    if (!activeRef.current) return
    const ms = Math.round(1000 / Math.max(0.25, optsRef.current.fps))
    timerRef.current = setTimeout(() => {
      processFrame()
      scheduleNext()
    }, ms)
  }, [processFrame])

  useEffect(() => {
    if (!opts.enabled) return

    activeRef.current = true

    const canvas = document.createElement('canvas')
    canvas.width  = FRAME_W
    canvas.height = FRAME_H
    canvasRef.current = canvas

    const video = document.createElement('video')
    video.muted      = true
    video.playsInline = true
    videoRef.current  = video

    navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    }).then((stream) => {
      if (!activeRef.current) { stream.getTracks().forEach((t) => t.stop()); return undefined }
      streamRef.current  = stream
      video.srcObject    = stream
      return video.play()
    }).then(() => {
      if (activeRef.current) scheduleNext()
    }).catch((err) => {
      console.warn('[MotionDetector] Camera access failed:', err)
    })

    return () => {
      activeRef.current = false
      if (timerRef.current) clearTimeout(timerRef.current)
      streamRef.current?.getTracks().forEach((t) => t.stop())
      timerRef.current    = null
      streamRef.current   = null
      videoRef.current    = null
      canvasRef.current   = null
      stateRef.current    = null
    }
  }, [opts.enabled, scheduleNext])
}
