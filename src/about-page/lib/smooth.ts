import { prefersReducedMotion } from "./perf"

export function scrollToY(top: number) {
  window.scrollTo({ top, behavior: prefersReducedMotion() ? "instant" : "smooth" })
}

export function scrollToHash(hash: string) {
  if (hash === "#" || hash === "#home") {
    scrollToY(0)
    return
  }
  const target = document.getElementById(hash.slice(1))
  if (!target) return
  const offset = hash === "#top" ? 0 : 88
  scrollToY(target.getBoundingClientRect().top + window.scrollY - offset)
}
