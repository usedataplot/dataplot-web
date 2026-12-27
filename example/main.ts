import { denyConsent, grantConsent, identify, initialize, reset, track } from '@usedataplot/web'
import { apiKey, host } from './config.ts'

const question = document.querySelector<HTMLElement>('#question')

function onClick(id: string, action: () => void) {
  document.querySelector(`#${id}`)?.addEventListener('click', action)
}

function answer(choice: () => void) {
  choice()
  if (question) question.hidden = true
}

initialize({
  apiKey,
  host,
  pageViews: true,
  debug: true,
  // Only called where the project's policy says people must be asked.
  onConsentNeeded: () => {
    if (question) question.hidden = false
  },
})

onClick('accept', () => answer(grantConsent))
onClick('decline', () => answer(denyConsent))
onClick('buy', () => track({ name: 'Checkout completed', properties: { total: 49 } }))
onClick('sign-in', () => identify('user_123', { plan: 'pro' }))
onClick('sign-out', reset)
