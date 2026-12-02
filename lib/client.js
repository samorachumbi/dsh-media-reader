/**
 * Client half of dsh-media-reader — drag-and-drop media into the composer.
 *
 * Why this exists: a text-only route refuses attached images before any tool
 * runs, and DSH has no audio/video attachment modality at all. Dropping a file
 * here sends its bytes to the plugin's host route, gets text back, and inserts
 * that text into the current draft — so the user does not have to copy a path.
 *
 * The drop target is registered into `conversation.input.left`. It also listens
 * on the nearest ancestor containing the composer textarea, so a file can be
 * dropped anywhere in the composer, not only on the button.
 */
window.__ModuleLoader__.load({
  id: 'dsh-media-reader',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    const React = require('react')

    const MAX_BYTES = 512 * 1024 * 1024
    const MEDIA_EXTENSION = /\.(png|jpe?g|webp|gif|mp3|wav|m4a|aac|flac|ogg|opus|mp4|mov|mkv|webm|m4v|avi|mpeg|mpg)$/iu
    // The FOUR image types the composer itself can attach. Everything else — documents, code, office formats,
    // archives — is claimed by this plugin instead, so a drop produces a reading rather than the composer's
    // "file type is not supported". There is deliberately NO list of readable file types: the host routes by
    // content (ffprobe for media, a universal reader for everything else), so a new file type is readable the day
    // it appears, with no list to update.
    const ATTACHABLE_IMAGE = /\.(png|jpe?g|webp|gif)$/iu
    const DOCUMENT_EXTENSION = /\.(pdf|md|markdown|txt|text|log|rst|csv|tsv|json|jsonl|ya?ml|html?|xml|srt|vtt|xlsx|xlsm|ods|odt|odp|docx|pptx)$/iu
    const MIME_EXTENSION = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'audio/mpeg': 'mp3',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/mp4': 'm4a',
      'audio/aac': 'aac',
      'audio/flac': 'flac',
      'audio/ogg': 'ogg',
      'video/mp4': 'mp4',
      'video/quicktime': 'mov',
      'video/webm': 'webm',
      'video/x-matroska': 'mkv'
    }

    // Claim unless the host has CONFIRMED this route accepts images. See the comment on canSeeImages.
    function shouldClaim(canSee) {
      return canSee !== true
    }

    // One owner per drop. The plugin owns EVERY file drop except the single case the harness itself can honour: a
    // confirmed vision route and every dropped file one of the four attachable image types. Documents, code, office
    // files, media on a text-only route, and mixed drops are all claimed — the harness has no modality for any of
    // them, and handing one over produces its "file type is not supported" refusal.
    // Takes the route verdict as a parameter: this helper lives at factory scope, while canSeeRef lives inside the
    // component. Closing over it here compiles but throws `canSeeRef is not defined` at the first real drop — caught
    // by the live browser audit, because no source-level guard can see a scope it never executes.
    function claimsDrop(canSee, list) {
      const native = canSee === true &&
        list.length > 0 &&
        list.every((file) => ATTACHABLE_IMAGE.test(String(file.name ?? '')))
      return !native
    }

    function uploadName(file) {
      const name = String(file.name ?? '').trim()
      if (MEDIA_EXTENSION.test(name) || DOCUMENT_EXTENSION.test(name)) return name
      const extension = MIME_EXTENSION[String(file.type ?? '').toLowerCase()]
      return extension === undefined ? name : `pasted.${extension}`
    }

    const BOX = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '6px',
      border: '1px dashed rgba(128,128,128,.45)',
      borderRadius: '8px',
      padding: '3px 9px',
      fontSize: '12px',
      lineHeight: '1.6',
      cursor: 'pointer',
      userSelect: 'none',
      whiteSpace: 'nowrap',
      background: 'transparent',
      color: 'inherit'
    }
    const STATUS = {
      fontSize: '11px',
      color: '#888',
      maxWidth: '260px',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap'
    }

    function hasFiles(event) {
      const types = event && event.dataTransfer && event.dataTransfer.types
      if (types === undefined || types === null) return false
      for (const type of types) if (type === 'Files') return true
      return false
    }

    function formatError(payload, fallback) {
      if (payload && typeof payload.error === 'string' && payload.error.length > 0) return payload.error
      return fallback
    }

    function MediaDrop(props) {
      const [busy, setBusy] = React.useState(false)
      const [over, setOver] = React.useState(false)
      const [status, setStatus] = React.useState('')
      const nodeRef = React.useRef(null)
      const fileRef = React.useRef(null)
      // WHO OWNS A DROP depends on the model that is selected RIGHT NOW. The composer's model selection lives in
      // the client `modelDirectories` service (the same store the Model row renders from); the session object
      // carries no provider/model at all — measured 2026-12-02: `session.requestHeader()` is undefined and every
      // drop was claimed, vision models included. Unknown still claims (an image handed to a text-only adapter
      // makes the message unsendable), but only while it is genuinely unknown.
      const canSeeByKey = React.useRef({})
      const pendingKeys = React.useRef({})
      const routeRef = React.useRef(null)

      // The current {provider, model} from the model directory, or null. Synchronous by design: the drop decision
      // is taken in the event handler. A directory that has not loaded yet is nudged to load.
      function currentRoute() {
        try {
          const directories = props.directories
          if (directories === undefined || directories === null || typeof directories.directoryFor !== 'function') return null
          const directory = directories.directoryFor(props.sessionId)
          const snapshot = directory.store.getSnapshot()
          if (snapshot.status === 'idle') directory.load().catch(() => {})
          const current = snapshot.current
          return current !== null && current !== undefined &&
            typeof current.provider === 'string' && typeof current.model === 'string'
            ? { provider: current.provider, model: current.model }
            : null
        } catch { return null }
      }

      const keyOf = (route) => (route === null ? null : route.provider + '/' + route.model)

      // Warm the modality cache for the selected model (and keep it warm across model switches, which happens
      // mid-session). The host owns the modality data; this only remembers the answer per model.
      React.useEffect(() => {
        let cancelled = false
        const tick = () => {
          const route = currentRoute()
          routeRef.current = route
          const key = keyOf(route)
          if (key === null) return
          if (Object.prototype.hasOwnProperty.call(canSeeByKey.current, key) || pendingKeys.current[key] === true) return
          pendingKeys.current[key] = true
          fetch('/media-reader/route?provider=' + encodeURIComponent(route.provider) + '&model=' + encodeURIComponent(route.model))
            .then((response) => (response.ok ? response.json() : null))
            .then((body) => {
              if (cancelled || body === null || body.ok !== true) return
              if (typeof body.canSeeImages === 'boolean') canSeeByKey.current[key] = body.canSeeImages
            })
            .catch(() => { /* stays unknown, which claims */ })
            .finally(() => { pendingKeys.current[key] = false })
        }
        tick()
        const timer = setInterval(tick, 1000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [props.sessionId])
      const draftRef = React.useRef(props.input?.draft ?? '')
      const processRef = React.useRef(null)

      React.useEffect(() => {
        draftRef.current = props.input?.draft ?? ''
      }, [props.input?.draft])

      // The vision route drops its answer intermittently — measured 2026-11-29: the same bytes posted twice returned
      // HTTP 200 and then HTTP 422 VISION_EMPTY. The host retries that internally; this retries the host, which is
      // what makes the recovery work even when the running host half predates that retry (it loads at boot, the
      // client does not). Only the transient code is retried — a hard failure is reported at once.
      const TRANSIENT_CODES = ['VISION_EMPTY']
      const UPLOAD_ATTEMPTS = 2
      const UPLOAD_RETRY_DELAY_MS = 400

      async function uploadOnce(file) {
        const response = await fetch('/media-reader/ingest', {
          method: 'POST',
          headers: {
            'content-type': 'application/octet-stream',
            'x-media-reader-client': '1',
            'x-media-reader-name': encodeURIComponent(uploadName(file))
          },
          body: file
        })
        const payload = await response.json().catch(() => ({}))
        if (response.ok !== true || payload.ok !== true) {
          const error = new Error(formatError(payload, `host returned HTTP ${response.status}`))
          error.code = typeof payload.code === 'string' ? payload.code : undefined
          throw error
        }
        return payload
      }

      async function uploadOne(file) {
        if (file.size > MAX_BYTES) {
          // Carry the same code the host uses, so the guidance below can name the limit instead of telling the
          // operator to re-drop a file that will fail identically — advice the code cannot keep.
          const over = new Error(`file is larger than ${Math.round(MAX_BYTES / (1024 * 1024))} MB`)
          over.code = 'UPLOAD_TOO_LARGE'
          throw over
        }
        let last = null
        for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt += 1) {
          try {
            return await uploadOnce(file)
          } catch (error) {
            last = error
            if (!TRANSIENT_CODES.includes(error?.code)) throw error
            if (attempt < UPLOAD_ATTEMPTS) {
              setStatus(`The reader returned an empty answer for ${uploadName(file)} — retrying…`)
              await new Promise((resolve) => { setTimeout(resolve, UPLOAD_RETRY_DELAY_MS) })
            }
          }
        }
        throw last
      }

      function appendToDraft(block) {
        const current = draftRef.current ?? ''
        const next = current.trim().length > 0 ? `${current}\n\n${block}` : block
        props.inputActions.setDraft(next)
        draftRef.current = next
      }

      async function processFiles(files) {
        // No extension filter here: the host routes by content, so every file goes and every refusal comes back
        // with a reason. "No supported file in that drop" was the allowlist talking, and the allowlist is gone.
        const list = [...files].filter((file) => file && file.size > 0)
        if (list.length === 0) return
        if (busy) return
        if (props.inputActions === undefined || typeof props.inputActions.setDraft !== 'function') {
          setStatus('composer draft is unavailable')
          return
        }
        setBusy(true)
        let label = 'the file'
        try {
          for (const file of list) {
            label = uploadName(file)
            setStatus(`Analyzing ${label}…`)
            const result = await uploadOne(file)
            appendToDraft(`[media: ${label}]\n${String(result.text ?? '').trim()}`)
            const activeRoute = routeRef.current
            const routeCanSee = activeRoute === null ? undefined : canSeeByKey.current[keyOf(activeRoute)]
            setStatus(shouldClaim(routeCanSee)
              ? `Added ${label} to the draft — read on this route, no image attachment sent`
              : `Added ${label} to the draft`)
          }
        } catch (error) {
          const reason = String(error?.message ?? error)
          // On a claimed drop the file is already gone from the composer, so a status line alone leaves the operator
          // with nothing at all — no attachment and no reading, which is exactly what was reported on 2026-11-29.
          // Put the failure into the draft where it is visible and actionable, in the same place the reading would
          // have gone, and say plainly that nothing was read.
          const overLimit = error?.code === 'UPLOAD_TOO_LARGE'
          const guidance = overLimit
            ? `The per-file limit is ${Math.round(MAX_BYTES / (1024 * 1024))} MB — drop a smaller file, or trim the video first.`
            : 'The file was not attached, so nothing was read. Re-drop it, or describe it in words.'
          appendToDraft(`[media: ${label} — NOT READ]\n${reason}\n${guidance}`)
          setStatus(`Failed: ${reason}`)
        } finally {
          setBusy(false)
        }
      }
      processRef.current = processFiles

      React.useEffect(() => {
        // Capture on window, not a guessed DOM root. The host's native attachment
        // handler rejects MP4/MP3 with "Only PNG, JPG, WebP, and GIF images are
        // supported"; a capture listener here runs first and stops that handler.
        const hasFileDrag = (event) => {
          const transfer = event.dataTransfer
          if (transfer === null || transfer === undefined) return false
          if (typeof transfer.types !== 'undefined' && transfer.types !== null) {
            for (const type of transfer.types) if (type === 'Files') return true
          }
          if (typeof transfer.items !== 'undefined' && transfer.items !== null) {
            for (const item of transfer.items) if (item.kind === 'file') return true
          }
          return (transfer.files?.length ?? 0) > 0
        }
        const onDragOver = (event) => {
          if (!hasFileDrag(event)) return
          event.preventDefault()
          if (event.dataTransfer !== null && event.dataTransfer !== undefined) {
            try { event.dataTransfer.dropEffect = 'copy' } catch { /* some browsers refuse during drag */ }
          }
          setOver(true)
        }
        const onDragEnter = (event) => {
          if (!hasFileDrag(event)) return
          event.preventDefault()
          setOver(true)
        }
        const onDragLeave = (event) => {
          if (event.relatedTarget === null || event.target === document.documentElement) setOver(false)
        }
        const onDrop = (event) => {
          if (!hasFileDrag(event)) return
          // `preventDefault` stops the browser navigating to the file. Whether the harness ALSO gets the drop is
          // decided below, by cost: letting it attach the file on a text-only route makes the message unsendable,
          // so there we swallow the event; on a confirmed-capable route we hand it over and the model keeps its
          // native image block. Swallowing it unconditionally was what once broke native image attachments.
          event.preventDefault()
          setOver(false)
          const files = event.dataTransfer?.files
          if (files === undefined || files === null) return
          const list = [...files]
          const route = routeRef.current
          const canSee = route === null ? undefined : canSeeByKey.current[keyOf(route)]
          if (claimsDrop(canSee, list)) {
            event.stopPropagation()
            // A claimed drop must also retire the drag, or the page freezes under a stuck overlay. The harness
            // (dsh-client-ui-attachment) counts `dragenter` in `dragDepth` and clears it only inside ITS OWN `drop`
            // handler and on `dragend` — and `stopPropagation` above is exactly what keeps its `drop` handler from
            // running. A drag that started outside the page (a file manager) never produces `dragend` in the page,
            // so on a claimed drop nothing would ever call its `reset()`: `dragActive` stays true and the
            // "Drag images here to add them" backdrop covers the whole window, which reads as a frozen composer.
            // The harness has exactly one `dragend` listener and it is that reset, which ignores its argument, so
            // dispatching the event ourselves is the harness's own recovery path, not a bypass of it.
            window.dispatchEvent(new Event('dragend'))
            processRef.current(files)
          }
        }
        // A pasted screenshot usually arrives in `clipboardData.items`, NOT in `clipboardData.files` — the
        // files list is empty for a screenshot tool, an image copied from a browser, or a clipboard manager.
        // Reading only `.files` meant the plugin stayed silent, the image went down the harness's attachment
        // path instead, and on a text-only route the model received
        // "[image omitted because this model accepts text only; attachment sha256:...]" — which is the exact
        // dead end this plugin exists to prevent.
        const filesFromClipboard = (clipboard) => {
          if (clipboard === null || clipboard === undefined) return []
          const direct = clipboard.files !== undefined && clipboard.files !== null ? [...clipboard.files] : []
          if (direct.length > 0) return direct
          const items = clipboard.items !== undefined && clipboard.items !== null ? [...clipboard.items] : []
          return items
            .filter((item) => item !== null && item !== undefined && item.kind === 'file')
            .map((item) => (typeof item.getAsFile === 'function' ? item.getAsFile() : null))
            .filter((file) => file !== null && file !== undefined)
        }
        const onPaste = (event) => {
          const files = filesFromClipboard(event.clipboardData)
          if (files.length === 0) return
          if (files.length === 0) return
          event.preventDefault()
          event.stopPropagation() // a paste is always ours: the harness would attach it and then refuse it
          processRef.current(files)
        }
        const onDragEnd = () => setOver(false)
        window.addEventListener('dragenter', onDragEnter, true)
        window.addEventListener('dragover', onDragOver, true)
        window.addEventListener('dragleave', onDragLeave, true)
        window.addEventListener('drop', onDrop, true)
        window.addEventListener('dragend', onDragEnd, true)
        window.addEventListener('paste', onPaste, true)
        return () => {
          window.removeEventListener('dragenter', onDragEnter, true)
          window.removeEventListener('dragover', onDragOver, true)
          window.removeEventListener('dragleave', onDragLeave, true)
          window.removeEventListener('drop', onDrop, true)
          window.removeEventListener('dragend', onDragEnd, true)
          window.removeEventListener('paste', onPaste, true)
        }
      }, [])

      const openPicker = () => {
        if (busy) return
        if (fileRef.current !== null) fileRef.current.click()
      }

      return React.createElement('span', {
        ref: nodeRef,
        style: { display: 'inline-flex', alignItems: 'center', gap: '6px', maxWidth: '100%' },
        'data-media-reader-drop': over ? 'over' : 'idle'
      },
        React.createElement('button', {
          type: 'button',
          style: {
            ...BOX,
            borderColor: over ? 'var(--dsw-alias-text-accent, #4f8cff)' : 'rgba(128,128,128,.45)',
            background: over ? 'color-mix(in srgb, var(--dsw-alias-text-accent, #4f8cff) 12%, transparent)' : 'transparent'
          },
          onClick: openPicker,
          disabled: busy,
          title: 'Drop any file here — image, audio, video, document, code — or click to choose one. The reading is inserted into the draft as text.'
        }, busy ? '⏳ Analyzing…' : '📎 Drop file'),
        React.createElement('input', {
          ref: fileRef,
          type: 'file',
          accept: '*/*', // any file: the host routes by content, so the picker must not re-impose a list
          multiple: true,
          style: { display: 'none' },
          onChange: (event) => {
            const files = event.target.files
            if (files !== null && files !== undefined) processRef.current(files)
            event.target.value = ''
          }
        }),
        status.length > 0 ? React.createElement('span', { style: STATUS, title: status }, status) : null
      )
    }

    function apply(ctx) {
      // The entry must DECLARE the services it reads: the 0.2.x client runtime wires services through the entry's
      // `inject` list, so a bare ctx.get('slots') there finds nothing and the whole component silently never
      // mounts — measured 2026-12-01 on DSH 0.2.2-rc.5: host routes and tools all live, no chip, no console error.
      // ORDER MATTERS. On 0.1.1-rc.2, `ctx.slots` exists but is a DIFFERENT object from `ctx.get('slots')` — both
      // carry .inject, so nothing throws; mounting through the decoy renders no chip. The legacy path must win
      // when it works; ctx.slots is the 0.2.x fallback for hosts where ctx.get is undefined.
      let directories
      try { directories = typeof ctx.get === 'function' ? ctx.get('modelDirectories') : undefined } catch { directories = undefined }
      if (directories === undefined && ctx.modelDirectories !== undefined) directories = ctx.modelDirectories
      const install = (slots) => ctx.effect(() => slots.inject('conversation.input.left', () => slots.register(
        { name: 'conversation.input.left', id: 'media-reader-drop' },
        (props) => React.createElement(MediaDrop, Object.assign({}, props, { directories }))
      )))
      if (typeof ctx.get === 'function') {
        const legacy = ctx.get('slots')
        if (legacy !== undefined) return install(legacy)
      }
      if (ctx.slots !== undefined) return install(ctx.slots)
      if (typeof ctx.inject === 'function') return ctx.inject(['slots'], (scope) => install(scope.slots))
      // Never a silent return: a missing chip with no message is a platform change hiding as "nothing to see".
      console.warn('[dsh-media-reader] slots service unavailable; composer drop chip not mounted')
    }

    // modelDirectories is the client service that owns the composer's model selection. Without it declared here the
    // service is invisible to this context and every drop looks like "unknown route" — the 2026-12-02 defect.
    exports.inject = ['slots', 'modelDirectories']
    exports.apply = apply
    return module.exports
  }
})
