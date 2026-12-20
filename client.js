window.__ModuleLoader__.load({
  id: 'dsh-llm-julianwl',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'julianwl'
    const dictionaries = {
      zh: {
        title: '聚联AI 登录',
        loginHint: '请登录 chat.julianwl.com 账号。登录成功后凭据保存在本机，连接正常时不再弹出登录。',
        username: '账号',
        password: '密码',
        usernamePlaceholder: '手机号 / 邮箱 / 用户名',
        passwordPlaceholder: '密码',
        login: '登录',
        loggingIn: '登录中…',
        later: '稍后',
        loginFailed: '登录失败',
        loginRequired: '需要登录聚联AI',
        offline: '聚联AI 离线',
        accountLabel: '聚联AI：',
        advancedBalance: '高级模型余额',
        imageBalance: '生图模型余额',
        normalBalance: '普通余额',
        checkedInToday: '今日已签到',
        checkInSuccess: '今日已签到',
        checkInFailed: '签到失败',
        checkInDisabled: '未签到',
        openLogin: '登录',
        refresh: '刷新',
        refreshing: '刷新中…',
        settingsTitle: '聚联AI 账号',
        accountSection: '账号状态',
        balanceSection: '余额',
        checkInSection: '每日签到',
        switchAccount: '切换 / 登录账号',
        refreshNow: '刷新余额与签到',
        checkedIn: '已签到',
        notCheckedIn: '未签到',
        lastUpdated: '上次更新',
        colon: '：',
        loading: '加载中…',
        requestTimeout: '请求超时，请稍后重试',
        note: '每天会根据网站规则自动签到一次；模型调用后余额也会自动更新。',
      },
      en: {
        title: 'JulianWL Sign In',
        loginHint: 'Sign in to your chat.julianwl.com account. Credentials are stored locally; once connected, this dialog will not appear again.',
        username: 'Account',
        password: 'Password',
        usernamePlaceholder: 'Phone / Email / Username',
        passwordPlaceholder: 'Password',
        login: 'Sign In',
        loggingIn: 'Signing in…',
        later: 'Later',
        loginFailed: 'Sign-in failed',
        loginRequired: 'JulianWL sign-in required',
        offline: 'JulianWL offline',
        accountLabel: 'JulianWL: ',
        advancedBalance: 'Advanced balance',
        imageBalance: 'Image balance',
        normalBalance: 'Normal balance',
        checkedInToday: 'Checked in today',
        checkInSuccess: 'Checked in today',
        checkInFailed: 'Check-in failed',
        checkInDisabled: 'Not checked in',
        openLogin: 'Sign In',
        refresh: 'Refresh',
        refreshing: 'Refreshing…',
        settingsTitle: 'JulianWL Account',
        accountSection: 'Account status',
        balanceSection: 'Balances',
        checkInSection: 'Daily check-in',
        switchAccount: 'Switch / sign in account',
        refreshNow: 'Refresh balance & check-in',
        checkedIn: 'Checked in',
        notCheckedIn: 'Not checked in',
        lastUpdated: 'Last updated',
        colon: ': ',
        loading: 'Loading…',
        requestTimeout: 'The request timed out. Please try again.',
        note: 'Automatically checks in once per day according to the site rules; balances also update after model calls.',
      },
    }

    const cardStyle = {
      width: 'min(380px, calc(100vw - 32px))',
      boxSizing: 'border-box',
      padding: 20,
      display: 'grid',
      gap: 12,
      borderRadius: 12,
      border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.28))',
      background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
      color: 'var(--dsw-alias-label-primary, #1f2328)',
      boxShadow: '0 18px 48px rgba(0,0,0,0.28)',
    }
    const fieldStyle = { display: 'grid', gap: 5, fontSize: 12 }
    const inputStyle = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '8px 10px',
      fontSize: 13,
      borderRadius: 6,
      border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.35))',
      background: 'var(--dsw-alias-bg-base, transparent)',
      color: 'inherit',
      outline: 'none',
    }
    const primaryButtonStyle = {
      padding: '8px 14px',
      borderRadius: 6,
      border: 'none',
      cursor: 'pointer',
      fontSize: 13,
      color: '#fff',
      background: 'var(--dsw-alias-brand-primary, #2563eb)',
    }
    const secondaryButtonStyle = {
      padding: '8px 14px',
      borderRadius: 6,
      cursor: 'pointer',
      fontSize: 13,
      color: 'inherit',
      background: 'transparent',
      border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.35))',
    }
    const linkButtonStyle = {
      padding: '2px 6px',
      borderRadius: 4,
      cursor: 'pointer',
      fontSize: 12,
      color: 'inherit',
      background: 'transparent',
      border: '1px solid transparent',
      opacity: 0.85,
    }
    const errorStyle = {
      padding: '7px 9px',
      borderRadius: 6,
      fontSize: 12,
      lineHeight: 1.45,
      color: 'var(--dsw-alias-label-danger, #b42318)',
      background: 'var(--dsw-alias-bg-danger, rgba(239,68,68,0.10))',
      border: '1px solid rgba(239,68,68,0.25)',
      overflowWrap: 'anywhere',
    }
    const bottomBarStyle = {
      display: 'flex',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: '4px 16px',
      width: '100%',
      boxSizing: 'border-box',
      padding: '4px 12px',
      fontSize: 12,
      lineHeight: '18px',
      color: 'var(--dsw-alias-label-secondary, #666)',
      background: 'var(--dsw-alias-bg-layer-1, transparent)',
      borderTop: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.18))',
    }

    const endpoint = (path) => new URL('/api/llm-julianwl/' + path, document.baseURI)
    const formatNumber = (value) => {
      if (value === undefined || value === null || value === '') return '--'
      const n = Number(value)
      return Number.isFinite(n) ? n.toLocaleString('zh-CN') : String(value)
    }
    const formatTime = (value) => {
      if (!value) return ''
      try { return new Date(value).toLocaleTimeString() } catch { return '' }
    }
    async function fetchJson(path, options = {}) {
      const response = await fetch(endpoint(path), {
        credentials: 'same-origin',
        ...options,
        headers: { accept: 'application/json', ...(options.headers || {}) },
      })
      let data = null
      try { data = await response.json() } catch { /* ignore */ }
      if (!data) throw new Error('HTTP ' + response.status)
      return data
    }
    const openLogin = () => {
      try { window.dispatchEvent(new CustomEvent('julianwl-open-login')) } catch { /* ignore */ }
    }
    const notifyStateRefresh = () => {
      try { window.dispatchEvent(new CustomEvent('julianwl-state-refresh')) } catch { /* ignore */ }
    }
    function useT(ctx) {
      const subscribe = React.useCallback((fn) => ctx.locale.subscribe(fn), [ctx])
      const getSnapshot = React.useCallback(() => ctx.locale.getSnapshot(), [ctx])
      React.useSyncExternalStore(
        subscribe,
        getSnapshot,
      )
      return ctx.locale.bind(NS)
    }
    /**
     * One shared snapshot of /api/llm-julianwl/state for every component. Each
     * component used to run its own 15-second poller (three requests per tick,
     * and the login overlay kept polling while hidden); the poll now runs only
     * while at least one component is mounted.
     */
    function createHostStateStore() {
      let snapshot = null
      const listeners = new Set()
      let timer = null
      let inFlight = null
      const emit = () => { for (const listener of [...listeners]) listener() }
      const set = (value) => {
        if (value === snapshot) return
        snapshot = value
        emit()
      }
      const onRefresh = () => { void load() }
      const load = async () => {
        if (inFlight) return inFlight
        inFlight = (async () => {
          try {
            set(await fetchJson('state', { signal: AbortSignal.timeout(10000) }))
          } catch (error) {
            set({ ...(snapshot || {}), offline: true, error: String(error?.message || error) })
          } finally {
            inFlight = null
          }
        })()
        return inFlight
      }
      const subscribe = (listener) => {
        listeners.add(listener)
        if (listeners.size === 1) {
          void load()
          timer = setInterval(() => { void load() }, 15000)
          window.addEventListener('julianwl-state-refresh', onRefresh)
        }
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0) {
            clearInterval(timer)
            timer = null
            window.removeEventListener('julianwl-state-refresh', onRefresh)
          }
        }
      }
      return { subscribe, getSnapshot: () => snapshot, set }
    }

    function useHostState(store) {
      const snapshot = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
      return [snapshot, store.set]
    }

    function LoginOverlay(ctx, store) {
      return function LoginOverlayComponent() {
        const t = useT(ctx)
        const [state, setState] = useHostState(store)
        const [dismissed, setDismissed] = React.useState(false)
        const [username, setUsername] = React.useState('')
        const [password, setPassword] = React.useState('')
        const [busy, setBusy] = React.useState(false)
        const [error, setError] = React.useState('')
        const previousNeeds = React.useRef(false)
        // Dismissing must not leave the typed password in component state.
        const dismiss = () => { setDismissed(true); setPassword('') }
        React.useEffect(() => {
          const needs = Boolean(state?.needsLogin)
          if (needs && !previousNeeds.current) {
            setDismissed(false)
            setError('')
          }
          previousNeeds.current = needs
          if (state?.username && !username) setUsername(state.username)
        }, [state?.needsLogin, state?.username])
        React.useEffect(() => {
          const open = () => { setDismissed(false); setError('') }
          window.addEventListener('julianwl-open-login', open)
          return () => window.removeEventListener('julianwl-open-login', open)
        }, [])
        if (!state || !state.needsLogin || dismissed) return null
        const submit = async (event) => {
          event.preventDefault()
          if (busy) return
          setBusy(true)
          setError('')
          try {
            const result = await fetchJson('login', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ username, password }),
              // The host chains login, balance and check-in calls, so give it
              // time, but never leave the form frozen on "Signing in…" forever.
              signal: AbortSignal.timeout(120000),
            })
            if (result?.state) setState(result.state)
            if (!result?.ok) {
              setError(result?.error || t('loginFailed'))
              setPassword('')
              setDismissed(false)
              return
            }
            setPassword('')
            setDismissed(false)
            notifyStateRefresh()
          } catch (err) {
            setPassword('')
            setDismissed(false)
            setError(err?.name === 'TimeoutError' ? t('requestTimeout') : String(err?.message || err))
          } finally {
            setBusy(false)
          }
        }
        return h('div', {
          role: 'dialog',
          'aria-modal': 'true',
          style: {
            position: 'fixed', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: 16, background: 'rgba(0,0,0,0.45)', pointerEvents: 'auto', zIndex: 1000,
          },
        }, h('form', { onSubmit: submit, style: cardStyle },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 } },
            h('h2', { style: { margin: 0, fontSize: 18 } }, t('title')),
            h('button', { type: 'button', disabled: busy, onClick: dismiss, style: linkButtonStyle, 'aria-label': t('later') }, '×')),
          h('p', { style: { margin: 0, fontSize: 12, lineHeight: 1.55, color: 'var(--dsw-alias-label-secondary, #666)' } }, t('loginHint')),
          h('label', { style: fieldStyle },
            h('span', null, t('username')),
            h('input', {
              value: username, disabled: busy, autoComplete: 'username', placeholder: t('usernamePlaceholder'), style: inputStyle,
              onChange: (event) => setUsername(event.target.value),
            })),
          h('label', { style: fieldStyle },
            h('span', null, t('password')),
            h('input', {
              type: 'password', value: password, disabled: busy, autoComplete: 'current-password',
              placeholder: t('passwordPlaceholder'), style: inputStyle,
              onChange: (event) => setPassword(event.target.value),
            })),
          error ? h('div', { role: 'alert', style: errorStyle }, error) : null,
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 2 } },
            h('button', { type: 'button', disabled: busy, onClick: dismiss, style: secondaryButtonStyle }, t('later')),
            h('button', { type: 'submit', disabled: busy, style: primaryButtonStyle }, busy ? t('loggingIn') : t('login')))))
      }
    }

    function BalanceBar(ctx, store) {
      return function BalanceBarComponent() {
        const t = useT(ctx)
        const [state, setState] = useHostState(store)
        const [busy, setBusy] = React.useState(false)
        if (!state) return null
        const balance = state.balance || {}
        const online = Boolean(state.authenticated && !state.offline)
        const refresh = async () => {
          if (busy) return
          setBusy(true)
          try {
            const result = await fetchJson('refresh', { method: 'POST', signal: AbortSignal.timeout(120000) })
            if (result?.state) setState(result.state)
          } catch { /* polling will refresh */ }
          finally { setBusy(false) }
        }
        const statusTitle = state.error || ''
        return h('div', { style: bottomBarStyle, 'data-julianwl-balance-bar': 'true' },
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }, title: statusTitle },
            h('span', {
              style: {
                width: 7, height: 7, borderRadius: '50%', flex: '0 0 auto',
                background: online ? '#22c55e' : state.needsLogin ? '#ef4444' : '#f59e0b',
              },
            }),
            h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 190 } },
              state.authenticated ? t('accountLabel') + String(state.username || '-') : state.needsLogin ? t('loginRequired') : t('offline'))),
          h('span', null, t('advancedBalance') + t('colon'), h('strong', { style: { fontWeight: 600 } }, formatNumber(balance.model4Count))),
          h('span', null, t('imageBalance') + t('colon'), h('strong', { style: { fontWeight: 600 } }, formatNumber(balance.drawMjCount))),
          state.checkIn ? h('span', {
            title: state.checkIn.error || state.checkIn.message || '',
            style: { color: state.checkIn.signed ? 'var(--dsw-alias-label-secondary, #666)' : 'var(--dsw-alias-label-warning, #b45309)' },
          }, state.checkIn.signed ? t('checkedInToday') : t('checkInFailed')) : null,
          h('span', { style: { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6 } },
            state.needsLogin ? h('button', { type: 'button', onClick: openLogin, style: linkButtonStyle }, t('openLogin')) : null,
            h('button', { type: 'button', onClick: refresh, disabled: busy, style: linkButtonStyle }, busy ? t('refreshing') : t('refresh'))))
      }
    }

    function AccountSettings(ctx, store) {
      return function AccountSettingsComponent() {
        const t = useT(ctx)
        const [state, setState] = useHostState(store)
        const [username, setUsername] = React.useState('')
        const [password, setPassword] = React.useState('')
        const [busy, setBusy] = React.useState(false)
        const [error, setError] = React.useState('')
        React.useEffect(() => {
          if (state?.username && !username) setUsername(state.username)
        }, [state?.username])
        const submit = async (event) => {
          event.preventDefault()
          if (busy) return
          setBusy(true)
          setError('')
          try {
            const result = await fetchJson('login', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ username, password }),
              signal: AbortSignal.timeout(120000),
            })
            if (result?.state) setState(result.state)
            if (!result?.ok) { setError(result?.error || t('loginFailed')); setPassword('') }
            else { setPassword(''); notifyStateRefresh() }
          } catch (err) {
            setPassword('')
            setError(err?.name === 'TimeoutError' ? t('requestTimeout') : String(err?.message || err))
          } finally {
            setBusy(false)
          }
        }
        const refresh = async () => {
          if (busy) return
          setBusy(true)
          setError('')
          try {
            const result = await fetchJson('refresh', { method: 'POST', signal: AbortSignal.timeout(120000) })
            if (result?.state) setState(result.state)
            if (result?.ok === false) setError(result?.error || t('checkInFailed'))
            else notifyStateRefresh()
          } catch (err) {
            setError(err?.name === 'TimeoutError' ? t('requestTimeout') : String(err?.message || err))
          } finally {
            setBusy(false)
          }
        }
        const balance = state?.balance || {}
        const status = !state ? t('loading') : state.authenticated ? (state.offline ? t('offline') : t('accountLabel') + String(state.username || '-')) : state.needsLogin ? t('loginRequired') : t('offline')
        const checkin = state?.checkIn
        return h('section', { style: { display: 'grid', gap: 16, padding: 20, color: 'var(--dsw-alias-label-primary, inherit)', maxWidth: 720 } },
          h('h2', { style: { margin: 0, fontSize: 18 } }, t('settingsTitle')),
          h('div', { style: { display: 'grid', gap: 6 } },
            h('div', { style: { fontSize: 12, fontWeight: 600, opacity: 0.75 } }, t('accountSection')),
            h('div', { style: { fontSize: 13 } }, status, state?.error ? ' · ' + state.error : '')),
          h('div', { style: { display: 'grid', gap: 6 } },
            h('div', { style: { fontSize: 12, fontWeight: 600, opacity: 0.75 } }, t('balanceSection')),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px 20px', fontSize: 13 } },
              h('span', null, t('advancedBalance') + t('colon'), h('strong', null, formatNumber(balance.model4Count))),
              h('span', null, t('imageBalance') + t('colon'), h('strong', null, formatNumber(balance.drawMjCount))),
              h('span', null, t('normalBalance') + t('colon'), h('strong', null, formatNumber(balance.model3Count))),
              state?.lastBalanceAt ? h('span', { style: { opacity: 0.65 } }, t('lastUpdated') + t('colon') + formatTime(state.lastBalanceAt)) : null)),
          h('div', { style: { display: 'grid', gap: 6 } },
            h('div', { style: { fontSize: 12, fontWeight: 600, opacity: 0.75 } }, t('checkInSection')),
            h('div', { style: { fontSize: 13, overflowWrap: 'anywhere' } },
              checkin?.date ? checkin.date + ' · ' : '',
              checkin?.signed ? t('checkedIn') : checkin?.error ? t('checkInFailed') + t('colon') + checkin.error : t('notCheckedIn'))),
          h('form', { onSubmit: submit, style: { display: 'grid', gap: 8, maxWidth: 360 } },
            h('div', { style: { fontSize: 12, fontWeight: 600, opacity: 0.75 } }, t('switchAccount')),
            h('label', { style: fieldStyle }, h('span', null, t('username')),
              h('input', { value: username, disabled: busy, autoComplete: 'username', style: inputStyle, onChange: (event) => setUsername(event.target.value) })),
            h('label', { style: fieldStyle }, h('span', null, t('password')),
              h('input', { type: 'password', value: password, disabled: busy, autoComplete: 'current-password', style: inputStyle, onChange: (event) => setPassword(event.target.value) })),
            error ? h('div', { role: 'alert', style: errorStyle }, error) : null,
            h('div', { style: { display: 'flex', gap: 8 } },
              h('button', { type: 'submit', disabled: busy, style: primaryButtonStyle }, busy ? t('loggingIn') : t('login')),
              h('button', { type: 'button', disabled: busy, onClick: refresh, style: secondaryButtonStyle }, t('refreshNow')))),
          h('p', { style: { margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary, #666)' } }, t('note')))
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries))
        const store = createHostStateStore()
        const Login = LoginOverlay(ctx, store)
        const Bar = BalanceBar(ctx, store)
        const Settings = AccountSettings(ctx, store)
        // Each registration is isolated. shell.bottom is a single-occupancy slot
        // and a second registration at the same priority throws; ctx.slots.inject
        // rethrows that synchronously, which used to abort apply() before the
        // login overlay and the settings section were registered. A distinct
        // priority avoids the clash without shadowing the existing occupant.
        const inject = (slot, register) => {
          try { ctx.slots.inject(slot, register) }
          catch (error) { ctx.logger?.warn?.(`[llm-julianwl] failed to register ${slot}: ${error?.message ?? error}`) }
        }
        inject('shell.bottom', () => ctx.slots.register({ name: 'shell.bottom', priority: 10 }, Bar))
        inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'julianwl-login', order: 80 }, Login))
        inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'julianwl-account', order: 62,
          label: () => ctx.locale.bind(NS)('settingsTitle'),
        }, Settings))
      },
    }
  },
})
