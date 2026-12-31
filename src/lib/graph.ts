import {
  PublicClientApplication,
  BrowserAuthError,
  InteractionRequiredAuthError,
  type AccountInfo,
} from '@azure/msal-browser'
import { graphResult, retryGraph } from './graphResponse'
import { config } from './config'
import { fetchAllTasks } from './batch'
import type { Api, NewTask, Task, TaskList } from './types'

const SCOPES = [
  'User.Read',
  'Tasks.ReadWrite',
  'Tasks.ReadWrite.Shared',
  'Calendars.ReadWrite',
  'Mail.Send',
]
const GRAPH = 'https://graph.microsoft.com/v1.0'
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone

let msal: PublicClientApplication | null = null

// HLWT Hub: inside the hub's frame, Microsoft's sign-in page refuses to load (it can't be
// framed), so sign-in and token renewal use a pop-up window instead of a full-page redirect.
// At the top level (todo.hlwt.com opened directly) nothing changes.
export const embedded = (() => {
  try { return window.self !== window.top } catch { return true }
})()
// Where Microsoft sends the pop-up back to. It must be a redirect URI registered on the To Do's
// Entra app (29483c74-…), and only https://todo.hlwt.com (and /) is: /popup.html never was, so
// pop-up sign-in inside the hub ended on Microsoft's AADSTS50011 error page. The board's own
// page hands the answer to the window that opened the pop-up (src/main.tsx).
const POPUP_REDIRECT = () => window.location.origin

async function getMsal() {
  if (!msal) {
    msal = new PublicClientApplication({
      auth: {
        clientId: config.clientId!,
        authority: `https://login.microsoftonline.com/${config.tenant}`,
        redirectUri: window.location.origin,
      },
      cache: { cacheLocation: 'localStorage' },
    })
    await msal.initialize()
    await msal.handleRedirectPromise()
    // tidy the address bar once MSAL has consumed the sign-in response
    if (/[?&]state=/.test(window.location.search)) window.history.replaceState(null, '', window.location.pathname)
  }
  return msal
}

// HLWT Hub: who the hub signed in (null when To Do's isn't behind the hub, e.g. local dev).
let hubWho: Promise<{ email: string; name: string } | null> | null = null
export function hubIdentity() {
  if (!hubWho) {
    hubWho = fetch('/hub/me', { credentials: 'same-origin', cache: 'no-store' })
      .then(async (r) => (r.ok ? ((await r.json()) as { email: string; name: string }) : null))
      .catch(() => null)
  }
  return hubWho
}

export async function currentAccount(): Promise<AccountInfo | null> {
  const m = await getMsal()
  const hub = await hubIdentity()
  if (hub?.email) {
    // Through the hub: use the Microsoft account of the person the hub signed in, never
    // someone else's left in this browser.
    const want = hub.email.toLowerCase()
    const known = m.getAllAccounts().find((a) => a.username.toLowerCase() === want)
    if (known) {
      m.setActiveAccount(known)
      return known
    }
    // Silent single sign-on with the hub's email as the hint: no Microsoft screen when the
    // browser still has a Microsoft session and allows Microsoft's hidden frame.
    try {
      const r = await m.ssoSilent({ scopes: SCOPES, loginHint: hub.email })
      m.setActiveAccount(r.account)
      return r.account
    } catch {
      return null // the board shows one "Continue as …" button (a pop-up needs a click)
    }
  }
  return m.getActiveAccount() ?? m.getAllAccounts()[0] ?? null
}

export async function signIn() {
  const m = await getMsal()
  const loginHint = (await hubIdentity())?.email
  if (embedded) {
    const r = await m.loginPopup({ scopes: SCOPES, redirectUri: POPUP_REDIRECT(), loginHint })
    m.setActiveAccount(r.account)
    window.location.reload()
    return
  }
  await m.loginRedirect({ scopes: SCOPES, loginHint })
}

export async function signOut() {
  const m = await getMsal()
  if (embedded) {
    await m.logoutPopup({ postLogoutRedirectUri: POPUP_REDIRECT(), mainWindowRedirectUri: window.location.href })
    window.location.reload()
    return
  }
  await m.logoutRedirect()
}

// One token request at a time: the board fires several Graph calls together, and parallel renewals
// (or parallel sign-in redirects) used to collide and fail.
let inflight: Promise<string> | null = null
function token(force = false): Promise<string> {
  if (!inflight) inflight = fetchToken(force).finally(() => { inflight = null })
  return inflight
}

async function fetchToken(force: boolean): Promise<string> {
  const m = await getMsal()
  const account = m.getActiveAccount() ?? m.getAllAccounts()[0]
  if (!account) throw new Error('Not signed in')
  try {
    return (await m.acquireTokenSilent({ scopes: SCOPES, account, forceRefresh: force })).accessToken
  } catch (e) {
    // Silent renewal can fail (expired session) or time out (browsers that block the hidden
    // sign-in frame: Safari, Brave, strict Chrome). Fall back to a normal Microsoft sign-in page.
    const needsSignIn =
      e instanceof InteractionRequiredAuthError ||
      (e instanceof BrowserAuthError && e.errorCode !== 'interaction_in_progress')
    if (needsSignIn && embedded) {
      return (await m.acquireTokenPopup({ scopes: SCOPES, account, redirectUri: POPUP_REDIRECT() })).accessToken
    }
    if (needsSignIn && !redirectedRecently()) {
      await m.acquireTokenRedirect({ scopes: SCOPES, account })
      return new Promise<string>(() => {}) // page is navigating away
    }
    throw e
  }
}

// Guards against a redirect loop if sign-in keeps failing.
function redirectedRecently() {
  try {
    const last = Number(sessionStorage.getItem('todoconnection.lastRedirect') ?? 0)
    if (Date.now() - last < 60_000) return true
    sessionStorage.setItem('todoconnection.lastRedirect', String(Date.now()))
  } catch { /* storage unavailable */ }
  return false
}

async function call<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  let refreshed = false
  let accessToken = await token()
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(path.startsWith('http') ? path : GRAPH + path, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    })
    // Token rejected (expired/revoked): get a fresh one once and retry.
    if (res.status === 401 && !refreshed) {
      refreshed = true
      accessToken = await token(true)
      continue
    }
    // Microsoft asks us to slow down: wait the time it names (capped), then try again.
    if (attempt < 3 && retryGraph(path, init.method ?? 'GET', res.status)) {
      const wait = Math.min(Number(res.headers.get('Retry-After')) || 2 ** (attempt + 1), 20)
      await new Promise((r) => setTimeout(r, wait * 1000))
      continue
    }
    if (res.status === 429) throw new Error('Microsoft is rate-limiting requests (429). Wait a minute, then press Refresh.')
    if (!res.ok) throw new Error(`Microsoft Graph ${res.status}: ${await res.text()}`)
    return graphResult<T>(path, res)
  }
}

async function all<T>(path: string): Promise<T[]> {
  const out: T[] = []
  let next: string | undefined = path
  while (next) {
    const page: { value: T[]; '@odata.nextLink'?: string } = await call(next)
    out.push(...page.value)
    next = page['@odata.nextLink']
  }
  return out
}

interface GTask {
  id: string
  title: string
  body?: { content: string }
  dueDateTime?: { dateTime: string }
  importance: Task['importance']
  status: string
  categories?: string[]
  lastModifiedDateTime: string
}

const fromGraph = (listId: string, g: GTask): Task => ({
  id: g.id,
  listId,
  title: g.title,
  notes: g.body?.content ?? '',
  due: g.dueDateTime ? g.dueDateTime.dateTime.slice(0, 10) : null,
  importance: g.importance,
  status: (['notStarted', 'inProgress', 'completed'].includes(g.status)
    ? g.status
    : 'notStarted') as Task['status'],
  labels: g.categories ?? [],
  modified: g.lastModifiedDateTime,
})

const toGraph = (t: Omit<NewTask, 'listId'>) => ({
  title: t.title,
  body: { content: t.notes, contentType: 'text' },
  // To Do stores a due *date*; midnight UTC keeps it on the same calendar day everywhere.
  dueDateTime: t.due ? { dateTime: `${t.due}T00:00:00.0000000`, timeZone: 'UTC' } : null,
  importance: t.importance,
  status: t.status,
  categories: t.labels,
})

export const graphApi: Api = {
  async getLists() {
    const lists = await all<{ id: string; displayName: string; isOwner: boolean; isShared: boolean; wellknownListName?: string }>(
      '/me/todo/lists',
    )
    return lists.map<TaskList>((l) => ({
      id: l.id,
      name: l.displayName,
      isOwner: l.isOwner,
      isShared: l.isShared,
      canDelete: l.isOwner && (l.wellknownListName ?? 'none') === 'none',
    }))
  },
  getAllTasks: (lists) => fetchAllTasks(call, lists, (id, g) => fromGraph(id, g as GTask)),
  async getTasks(listId) {
    const tasks = await all<GTask>(`/me/todo/lists/${listId}/tasks?$top=100`)
    return tasks.map((t) => fromGraph(listId, t))
  },
  async createList(name) {
    const l = await call<{ id: string; displayName: string }>('/me/todo/lists', {
      method: 'POST',
      body: JSON.stringify({ displayName: name }),
    })
    return { id: l.id, name: l.displayName, isOwner: true, isShared: false, canDelete: true }
  },
  async deleteList(listId) {
    await call(`/me/todo/lists/${listId}`, { method: 'DELETE' })
  },
  async createTask(t) {
    const g = await call<GTask>(`/me/todo/lists/${t.listId}/tasks`, {
      method: 'POST',
      body: JSON.stringify(toGraph(t)),
    })
    return fromGraph(t.listId, g)
  },
  async updateTask(t) {
    await call(`/me/todo/lists/${t.listId}/tasks/${t.id}`, {
      method: 'PATCH',
      body: JSON.stringify(toGraph(t)),
    })
  },
  async moveTask(t, toListId) {
    const created = await this.createTask({ ...t, listId: toListId })
    await this.deleteTask(t)
    return created
  },
  async deleteTask(t) {
    await call(`/me/todo/lists/${t.listId}/tasks/${t.id}`, { method: 'DELETE' })
  },
  async createEvent({ subject, notes, start, minutes }) {
    const end = new Date(start.getTime() + minutes * 60_000)
    const iso = (d: Date) => {
      const p = (n: number) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`
    }
    return call<{ webLink?: string }>('/me/events', {
      method: 'POST',
      body: JSON.stringify({
        subject,
        body: { contentType: 'text', content: notes },
        start: { dateTime: iso(start), timeZone: TZ },
        end: { dateTime: iso(end), timeZone: TZ },
        showAs: 'busy',
        categories: ['ToDoConnection'],
      }),
    })
  },
  async sendMail({ to, subject, html }) {
    await call('/me/sendMail', {
      method: 'POST',
      body: JSON.stringify({
        message: {
          subject,
          body: { contentType: 'HTML', content: html },
          toRecipients: [{ emailAddress: { address: to } }],
        },
        saveToSentItems: true,
      }),
    })
  },
  async me() {
    const u = await call<{ displayName: string; mail?: string; userPrincipalName: string }>('/me')
    return { name: u.displayName, email: u.mail ?? u.userPrincipalName }
  },
}
