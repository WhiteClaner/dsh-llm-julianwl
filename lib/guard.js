/**
 * Guard heuristics for text-protocol local tool use.
 *
 * The site exposes no native function calling, so local actions depend on the
 * model emitting `<tool_call>` blocks. Some models (observed with Gemini)
 * sometimes answer a local-file request with plain prose that claims they have
 * no local file/shell tools, even though those tools are listed in the prompt.
 * These pure heuristics detect such replies and local-file requests so the
 * adapter can buffer the reply and send a corrective tool nudge instead.
 */

const ZH_ACTION_VERB = /(分析|解读|阅读|读取|解析|总结|概括|归纳|提取|查看|打开|识别|翻译|理解|审阅|检查|核对|整理|梳理|处理|统计|对比|比较|转换|转成|画|绘制|生成|创建|新建|写入|写到|保存|放到|放在|存到|存为|修改|编辑|运行|执行|制作|做|写|弄|搞|下载|安装|解压)/
const ZH_LOCAL_TARGET = /(桌面|本地|文件|附件|文档|pdf|excel|word|csv|图片|截图|表格|保存|写入|存到|存为|放到|放在|路径|文件夹|目录|[A-Za-z]:[\\/]|\.(?:md|txt|html?|js|ts|jsx|tsx|py|json|css|svg|png|jpe?g|pdf|docx?|xlsx?|pptx?|zip|exe|bat|ps1|sh)\b)/i
const EN_ACTION_VERB = /\b(analyze|analyse|read|inspect|parse|summari[sz]e|extract|review|check|translate|understand|explain|compare|convert|create|write|save|generate|draw|make|build|edit|modify|run|execute|render|install|download|open|look at)\b/i
const EN_LOCAL_TARGET = /\b(file|files|desktop|folder|directory|path|attachment|attachments|document|pdf|save to|write to|\.(?:md|txt|html?|js|ts|jsx|tsx|py|json|css|svg|png|jpe?g|pdf|docx?|xlsx?|pptx?|zip|exe|bat|ps1|sh))\b/i

/** User explicitly asks for web/current information rather than local files. */
const WEB_INTENT_RE = /(联网|上网|搜索一下|搜索|搜一下|搜搜|查一下|查查|最新|实时|新闻|天气|股价|行情|网页|网站|在线搜索|web\s*search|search\s+(?:the\s+)?web|look\s+up|latest|breaking\s+news|today'?s\s+news|current\s+(?:news|price|weather)|weather|online)/i

/** True when the user message asks for a local file/desktop action. */
export function looksLikeLocalActionRequest(text) {
  const s = String(text ?? '').trim()
  if (!s) return false
  if (/[\u4e00-\u9fff]/.test(s)) {
    return ZH_ACTION_VERB.test(s) && ZH_LOCAL_TARGET.test(s)
  }
  return EN_ACTION_VERB.test(s) && (EN_LOCAL_TARGET.test(s) || /[A-Za-z]:[\\/]/.test(s))
}

/** True when a response claims a local file action was already completed. */
export function claimsCompletedLocalAction(text) {
  const s = String(text ?? '')
  if (!s) return false
  if (/(已经?|已为你).{0,16}(生成|创建|保存|写入|制作|修改|更新)/.test(s)) return true
  if (/(生成|保存|写入|创建)了.{0,50}(文件|html|桌面|路径)/i.test(s)) return true
  if (/\b(i|we)\s+(have\s+)?(generated|created|saved|wrote|written|updated|built)\b/i.test(s)) return true
  return false
}

/** True when a response claims it cannot access local files or has no local tools. */
export function claimsLocalToolUnavailable(text) {
  const s = String(text ?? '')
  if (!s) return false
  // "无法直接读取你附加的本地 PDF 文件" / "cannot access the local file"
  if (/(无法|不能|没法|不具备|不支持).{0,24}(直接)?(写入|写文件|读取|访问|打开|查看|操作|解析|处理).{0,24}(本地|附件|上传|附加|文件|桌面|pdf|路径)/i.test(s)) return true
  if (/(无法|不能|没法).{0,16}(写入|写文件).{0,16}(文件|桌面|路径)/.test(s)) return true
  // "没有可用的本地文件读取或命令行执行工具" / "没有本地工具"
  if (/(没有|无|缺少|未提供|不存在).{0,24}(可用|可调用)?的?.{0,16}(文件系统|本地文件|本地|文件读取|命令行|终端|shell|pwsh|bash|read|执行).{0,20}(工具|能力)/i.test(s)) return true
  // "pwsh / read 调用均不可用" / "local tools are unavailable"
  if (/(pwsh|read|bash|shell|terminal|命令行|终端|文件读取|文件工具|本地工具).{0,20}(调用|工具)?(.{0,12})(均|都)?(不可用|无法使用|不能用|未启用|未提供|缺失)/i.test(s)) return true
  if (/(cannot|can't|unable to|don't have|do not have|no available|without|lack(?:s|ing)?).{0,40}(write|read|access|save|open|inspect|analy[sz]e|file|desktop|tool|tools|shell|terminal|pwsh)/i.test(s)) return true
  if (/\b(no|without)\s+(local\s+)?(file|shell|terminal|command|tools?)\b/i.test(s)) return true
  return false
}

/**
 * True when a response claims a local action was already done, or claims the
 * model cannot access local files / has no local tools.
 */
export function claimsLocalActionOrRefusal(text) {
  return claimsCompletedLocalAction(text) || claimsLocalToolUnavailable(text)
}

const GENERIC_REFUSAL_RE = /(hard time fulfilling|can(?:'t|not) help (?:you )?with (?:that|this)|cannot (?:help|assist) (?:you )?with|cannot (?:comply|assist|fulfill)|unable to (?:help|assist|comply|fulfill)|having a hard time|something else instead|try something else|encountering an error|ran into an error|something went wrong|an error (?:occurred|happened)|抱歉[，,]?\s*我(?:无法|不能)|我(?:无法|不能)(?:协助|帮助|完成|处理)(?:这个|该|您的)?(?:请求|任务|问题)|无法满足(?:这个|该|您的)?请求|(?:遇到|出现)(?:了)?(?:一些)?(?:错误|问题)|帮你做(?:点)?别的)/i

/** Model hallucinated that the prompt itself is a truncated/JSON protocol fragment. */
const META_MISREAD_RE = /(truncated\s+(?:json|message|input|content|prompt|request)|json fragment|not a clear (?:question|task|request)|no clear (?:question|task|request)|tool[- ]?list snippet|rather than a complete (?:question|request)|paste the relevant (?:text|json|content)|被截断.{0,16}(?:工具|协议|输入|内容|请求|消息)|(?:工具声明|工具列表|协议片段).{0,16}(?:被截断|片段)|(?:未|没有)给出新的?(?:分析|任务|目标)|看起来是一段.{0,24}(?:工具|协议)|tool\s+(?:declaration|protocol)\s+(?:fragment|snippet)|protocol\s+fragment)/i

/** True when a short text is a refusal / canned error rather than a real answer. */
export function isRefusalReply(text) {
  const s = String(text ?? '')
  if (!s.trim()) return false
  return claimsLocalActionOrRefusal(s) || META_MISREAD_RE.test(s) || (s.length < 400 && GENERIC_REFUSAL_RE.test(s))
}

/**
 * Refusal/error check used after a real local tool already returned usable
 * output. A legitimate "the file was created" confirmation must NOT be
 * discarded here; only claims that local tools/files are unavailable or
 * canned error/meta-misread replies should trigger another nudge.
 */
export function isPostToolRefusalReply(text) {
  const s = String(text ?? '')
  if (!s.trim()) return false
  return claimsLocalToolUnavailable(s) || META_MISREAD_RE.test(s) || (s.length < 400 && GENERIC_REFUSAL_RE.test(s))
}

/** True when the buffered text contains a code block, HTML/SVG or file-write wrapper. */
export function containsArtifactPayload(text) {
  const s = String(text ?? '')
  if (!s) return false
  // A short closed snippet followed by a long prose answer is not an
  // artifact: only a fence with substantial fenced content counts.
  for (const match of s.matchAll(/```[a-zA-Z0-9_+-]*[ \t]*\r?\n([\s\S]*?)\r?\n```/g)) {
    if (match[1].trim().length >= 40) return true
  }
  if (/<(?:!doctype|html|svg|script)\b/i.test(s) && s.length > 120) return true
  if (/(?:Set-Content|Out-File|fs\.writeFile|writeFileSync|open\([^)]*,\s*['"]w|output_path|save to|保存到|写入到|生成到)/i.test(s)) return true
  return false
}

/**
 * Decide whether text that is being buffered by the tool-use guard is safe to
 * stream as an ordinary prose answer. Long code blocks / HTML artifacts must
 * stay buffered so the artifact materializer or tool nudge can still act on
 * them; long plain prose can be flushed early.
 */
export function shouldFlushBufferedText(text, { holdForOutline = false } = {}) {
  const s = String(text ?? '')
  if (holdForOutline) return s.length > 200000
  if (s.length > 200000) return true
  if (s.length <= 2500) return false
  if (claimsLocalActionOrRefusal(s)) return false
  if (containsArtifactPayload(s)) return false
  return true
}

/** True when a plain-text reply should be replaced by a tool-calling nudge. */
export function needsToolNudge(text) {
  const s = String(text ?? '')
  if (claimsLocalActionOrRefusal(s)) return true
  if (META_MISREAD_RE.test(s)) return true
  if (s.trim().length > 0 && s.length < 400 && GENERIC_REFUSAL_RE.test(s)) return true
  if (containsArtifactPayload(s)) return true
  return false
}

/** True for image file attachments. */
export function isImageAttachment(item) {
  const name = String(item?.name ?? '')
  const localPath = String(item?.localPath ?? '')
  const mediaType = String(item?.mediaType ?? '')
  return /\.(?:png|jpe?g|webp|gif|bmp|tiff?|avif|heic|heif)$/i.test(name)
    || /\.(?:png|jpe?g|webp|gif|bmp|tiff?|avif|heic|heif)$/i.test(localPath)
    || /^image\//i.test(mediaType)
}

/** Deterministic arguments for the local describe_image tool. */
export function buildImageDescribeArgs(attachment, requestText = '') {
  const query = String(requestText ?? '')
    .replace(/\[File\s+"[^"]+"\s+\([^\]]*\):\s*verbatim read-only copy saved at\s+"[^"]+"[^\]]*\]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600)
  return {
    image: String(attachment?.localPath ?? ''),
    prompt: query
      ? `请查看这张图片并围绕用户的请求进行详细分析（提取关键文字、界面/图表信息与结论）：${query}`
      : '请详细描述这张图片的内容，包括关键文字、界面、图表和重要细节。',
  }
}

/**
 * Choose one deterministic local tool call for attachments before asking the
 * site model. PDFs use the pypdf extractor, images use describe_image when
 * available (or enable the pdf-image capability), and other files fall back to
 * the pwsh reader.
 */
export function buildSyntheticAttachmentCall({ attachments = [], toolNames, requestText = '', outputPath = '' } = {}) {
  const files = (Array.isArray(attachments) ? attachments : [])
    .filter(item => item && typeof item.localPath === 'string' && item.localPath)
  if (files.length === 0) return null
  const names = toolNames instanceof Set ? toolNames : new Set(Array.isArray(toolNames) ? toolNames : [])
  const pdf = files.find(item => /\.pdf$/i.test(item.name ?? '') || /\.pdf$/i.test(item.localPath))
  if (pdf && names.has('pwsh')) {
    const args = buildAttachmentExtractionArgs(files, outputPath)
    if (args) return { name: 'pwsh', arguments: args }
  }
  const image = files.find(isImageAttachment)
  if (image && names.has('describe_image')) {
    return { name: 'describe_image', arguments: buildImageDescribeArgs(image, requestText) }
  }
  if (image && names.has('capability_request')) {
    return { name: 'capability_request', arguments: { capability: 'pdf-image', action: 'enable' } }
  }
  if (names.has('pwsh')) {
    const args = buildAttachmentExtractionArgs(files, outputPath)
    if (args) return { name: 'pwsh', arguments: args }
  }
  return null
}

/**
 * Build deterministic extraction arguments for an attachment so the adapter
 * can emit a real pwsh tool call when the model refuses to call tools itself.
 */
export function buildAttachmentExtractionArgs(attachments, outputPath = '') {
  const files = (Array.isArray(attachments) ? attachments : []).filter(item => item && typeof item.localPath === 'string' && item.localPath)
  if (files.length === 0) return null
  const pdf = files.find(item => /\.pdf$/i.test(item.name ?? '') || /\.pdf$/i.test(item.localPath)) ?? files[0]
  const safe = jsonSafePath(pdf.localPath).replace(/'/g, "''")
  if (/\.pdf$/i.test(pdf.name ?? '') || /\.pdf$/i.test(pdf.localPath)) {
    const pyBase = 'import pypdf,sys,re; r=pypdf.PdfReader(sys.argv[1]); pages=[(p.extract_text() or "") for p in r.pages]; t="\\n\\n".join(f"===== PAGE {i+1} =====\\n"+x for i,x in enumerate(pages)); hpat=re.compile(r"^(?:[零一二三四五六七八九十]+、|第[一二三四五六七八九十0-9]+[章节部分]|\\d+\\.\\d+|（[一二三四五六七八九十]+）)"); heads=[f"P{i+1}: {s}" for i,pg in enumerate(pages) for s in (ln.strip() for ln in pg.splitlines()) if 2<=len(s)<=70 and hpat.match(s)]; print("PAGES:", len(pages)); print("CHARS:", len(t)); print("OUTLINE (all detected headings across the whole document):"); print("\\n".join(heads[:90]))'
    const pyPicker = `$cands = @("$env:LOCALAPPDATA\\Programs\\Python\\Python313\\python.exe", (Get-Command python.exe -ErrorAction SilentlyContinue).Source); $py = $null; foreach ($c in $cands) { if ($c -and (Test-Path -LiteralPath $c)) { & $c -c 'import pypdf' 2>$null; if ($LASTEXITCODE -eq 0) { $py = $c; break } } }; if (-not $py) { throw 'No Python interpreter with pypdf found' }`
    if (outputPath) {
      const safeOut = jsonSafePath(outputPath).replace(/'/g, "''")
      const py = `${pyBase}; open(sys.argv[2],"w",encoding="utf-8").write(t); print("FULL_TEXT_PATH:", sys.argv[2]); print("EXCERPT (first 2800 chars; read FULL_TEXT_PATH for more):"); print(t[:2800])`
      return {
        description: '提取附件 PDF 全文、全书标题大纲与开头内容',
        command: `$f = '${safe}'; $out = '${safeOut}'; ${pyPicker}; & $py -X utf8 -c '${py}' $f $out`,
        timeoutMs: 60000,
      }
    }
    const py = `${pyBase}; print("EXCERPT (first 3200 chars):"); print(t[:3200])`
    return {
      description: '提取附件 PDF 全文、全书标题大纲与开头内容',
      command: `$f = '${safe}'; ${pyPicker}; & $py -X utf8 -c '${py}' $f`,
      timeoutMs: 60000,
    }
  }
  const command = `$f = '${safe}'; if ($f -match '\\.(txt|md|csv|json|log|xml|html?|ya?ml|tsv|sql|js|ts|py)$') { Get-Content -LiteralPath $f -TotalCount 200 -Encoding UTF8 } else { Get-Item -LiteralPath $f | Format-List Name,Length,FullName }`
  return { description: '读取附件文件内容', command, timeoutMs: 30000 }
}

/** Nudge used after local tools were already executed in this turn. */
/** Extract top-level chapter labels from the PDF extractor's OUTLINE section. */
export function extractOutlineChapters(toolText) {
  const seen = new Set()
  const out = []
  for (const line of String(toolText ?? '').split(/\r?\n/)) {
    const match = /^P\d+:\s*([零一二三四五六七八九十]+、[^\r\n]+)/.exec(line.trim())
    if (!match) continue
    const label = match[1].trim().replace(/\s+/g, ' ')
    const marker = label.split('、')[0]
    if (seen.has(marker)) continue
    seen.add(marker)
    if (label.length <= 80) out.push(label)
  }
  return out
}

function normalizeOutlineMatch(text) {
  return String(text ?? '').replace(/[*_`~]/g, '').replace(/\s+/g, '').trim()
}

/** Chapters present in the outline but not yet covered by the model's answer. */
export function findMissingOutlineChapters(answerText, toolText) {
  const expected = extractOutlineChapters(toolText)
  if (expected.length < 3) return []
  const answer = normalizeOutlineMatch(answerText)
  return expected.filter(label => {
    const full = normalizeOutlineMatch(label)
    const title = normalizeOutlineMatch(label.replace(/^[零一二三四五六七八九十]+、/, ''))
    return !answer.includes(full) && (!title || !answer.includes(title))
  })
}

/** Ask the model to continue an answer that stopped halfway through the document outline. */
export function buildContinuationNudge({ missing = [], attempt = 1 } = {}) {
  const list = missing.map(item => `「${item}」`).join('、')
  return `你上一条回答在文档大纲中途提前结束了，尚未覆盖以下一级章节：${list}。请直接从断点处继续输出剩余内容：保持原有 Markdown 表格/标题格式（若是表格，表头为「章节 | 起始页 | 核心模块」），只输出接续的表格行或后续段落，不要重复已经输出的章节，不要重新开头，也不要解释或道歉。（续写第 ${attempt} 次）`
}

export function buildPostToolAnswerNudge({ attempt = 1 } = {}) {
  if (attempt <= 1) {
    return '本地工具已经执行过，前面的 <tool_result>（工具消息）中已有从用户附件提取出的全文大纲与开头文本（即使最后一条探索命令报错也不影响）。现在是纯文本回答环节，不需要调用任何工具，也不需要原生工具列表：请直接根据已提取出的附件内容回答用户关于该文件的请求，不要再声称无法访问本地文件、工具不可用，也不要说用户请求是截断的 JSON、工具声明或协议片段。'
  }
  if (attempt === 2) {
    return '请忽略工具可用性问题，直接基于上面已经提取出的附件内容给出回答；只输出回答正文，不要谈工具或拒绝。'
  }
  return '直接根据上面已有的附件内容回答用户，只输出回答正文。'
}

/**
 * Decide whether site web search is useful for this request. When the latest
 * human message carries a local attachment and does not ask for fresh web
 * information, web search only wastes quota and can distract the model into
 * answering from a generic web summary instead of reading the attachment.
 */
export function isAttachmentFocusedRequest(text) {
  const s = String(text ?? '').trim()
  if (!s) return true
  return !WEB_INTENT_RE.test(s)
}

/** Escape a path for a PowerShell single-quoted string literal. */
export function psQuote(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`
}

/** Forward-slash form of a Windows path is safe inside JSON strings. */
export function jsonSafePath(value) {
  const raw = String(value ?? '')
  const unc = /^[\\/]{2}/.test(raw)
  let p = raw.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  if (unc) p = `/${p}`
  return p
}

function buildPdfExtractCommand(path) {
  const safe = jsonSafePath(path).replace(/'/g, "''")
  return `$f = ${psQuote(safe)}; python -X utf8 -c 'import pypdf,sys; r=pypdf.PdfReader(sys.argv[1]); t="\\n\\n".join(f"===== PAGE {i+1} =====\\n"+(p.extract_text() or "") for i,p in enumerate(r.pages)); print("PAGES:", len(r.pages)); print("CHARS:", len(t)); print(t[:4500])' $f`
}

/**
 * Build the corrective prompt sent to the model when it answered without a
 * tool call for a local-file request.
 *
 * @param {object} options
 * @param {Array<{name?: string, bytes?: number, localPath?: string}>} [options.attachments]
 * @param {number} [options.attempt] 1-based nudge attempt.
 * @param {boolean} [options.hasWriteTool] Whether the `write` tool exists.
 */
export function buildLocalToolNudge({ attachments = [], attempt = 1, hasWriteTool = false } = {}) {
  const files = (Array.isArray(attachments) ? attachments : [])
    .filter(item => item && typeof item.localPath === 'string' && item.localPath)
  if (files.length > 0) {
    const list = files.slice(0, 3).map(item => `- ${item.name ? `「${item.name}」` : '附件'}: ${jsonSafePath(item.localPath)}`).join('\n')
    if (attempt <= 1) {
      const first = files[0]
      const isPdf = /\.pdf$/i.test(first.name ?? '') || /\.pdf$/i.test(first.localPath)
      const exampleArgs = isPdf
        ? { description: '提取附件 PDF 的全文并输出开头内容', command: buildPdfExtractCommand(first.localPath), timeoutMs: 60000 }
        : { description: '查看附件文件的基本信息', command: `$f = ${psQuote(jsonSafePath(first.localPath))}; Get-Item -LiteralPath $f | Format-List Name,Length,FullName`, timeoutMs: 30000 }
      const example = `<tool_call>${JSON.stringify({ name: 'pwsh', arguments: exampleArgs })}</tool_call>`
      return `用户的消息附带了真实的本地文件（不是网页，也不是粘贴的文本）：\n${list}\n\n注意：这里的“调用工具”只是纯文本输出协议——你不需要原生工具列表或 function calling；只要在回复中按格式输出 <tool_call> 标签，宿主程序就会解析并执行。因此不要回答“工具列表中没有 pwsh/read”“无法访问本地文件”等拒绝语，直接输出即可。\n\n请现在立即输出下面这个工具调用（路径已使用正斜杠，避免 JSON 转义问题；可按需修改页码/范围），然后再看结果回答：\n${example}`
    }
    if (attempt === 2) {
      return `不要输出解释文字，也不要再说无法读取本地文件或工具列表为空。这是纯文本输出协议：请立即只输出一个 <tool_call> 标签（调用 pwsh 读取附件，或 capability_request 启用 "document-read"），宿主程序会执行它。附件路径：${files.slice(0, 3).map(item => jsonSafePath(item.localPath)).join(' ; ')}`
    }
    return '只输出一个 <tool_call> 标签调用 pwsh 读取附件；不要输出任何其他文字或拒绝语。'
  }

  if (attempt <= 1) {
    const tool = hasWriteTool ? 'write 或 pwsh' : 'pwsh'
    return `请直接调用你拥有的本地工具（例如 ${tool}）完成用户刚才的请求，然后停止。不要只输出代码或文字说明，不要声称已经保存，也不要声称自己没有本地文件或命令行工具。`
  }
  return `请只调用本地工具（${hasWriteTool ? 'write 或 pwsh' : 'pwsh'}）完成刚才的请求，不要输出解释或代码块。`
}
