import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildAttachmentExtractionArgs,
  buildContinuationNudge,
  buildLocalToolNudge,
  buildPostToolAnswerNudge,
  buildSyntheticAttachmentCall,
  claimsLocalActionOrRefusal,
  containsArtifactPayload,
  findMissingOutlineChapters,
  isAttachmentFocusedRequest,
  isImageAttachment,
  isPostToolRefusalReply,
  isRefusalReply,
  looksLikeLocalActionRequest,
  needsToolNudge,
  jsonSafePath,
  shouldFlushBufferedText,
} from '../lib/guard.js'
import { parseToolTag } from '../lib/parser.js'

const geminiRefusal = '我目前无法直接读取你附加的本地 PDF 文件（`RNA-seq分析全流程 (1).pdf`，约 15.7 MB）：当前会话环境中没有可用的本地文件读取或命令行执行工具（`pwsh` / `read` 调用均不可用）。'

test('looksLikeLocalActionRequest recognizes analysis/read verbs for local files', () => {
  assert.equal(looksLikeLocalActionRequest('分析文件'), true)
  assert.equal(looksLikeLocalActionRequest('帮我分析一下这个PDF'), true)
  assert.equal(looksLikeLocalActionRequest('读取这个附件并总结'), true)
  assert.equal(looksLikeLocalActionRequest('画一个鹈鹕骑车，HTML文件，生成在本地桌面'), true)
  assert.equal(looksLikeLocalActionRequest('Analyze the attached PDF'), true)
  assert.equal(looksLikeLocalActionRequest('今天天气怎么样'), false)
  assert.equal(looksLikeLocalActionRequest('你好'), false)
})

test('claimsLocalActionOrRefusal catches the Gemini no-local-tools refusal', () => {
  assert.equal(claimsLocalActionOrRefusal(geminiRefusal), true)
  assert.equal(needsToolNudge(geminiRefusal), true)
  assert.equal(claimsLocalActionOrRefusal('I cannot access local files because I have no file or shell tools.'), true)
  assert.equal(claimsLocalActionOrRefusal('这个 PDF 主要讲 RNA-seq 的分析流程。'), false)
})

test('needsToolNudge catches canned generic refusals in a local-file context', () => {
  assert.equal(needsToolNudge("I'm having a hard time fulfilling your request. Can I help you with something else instead?"), true)
  assert.equal(needsToolNudge('I seem to be encountering an error. Can I try something else for you?'), true)
  assert.equal(needsToolNudge('抱歉，我无法完成这个请求。'), true)
  assert.equal(needsToolNudge('这个 PDF 主要讲 RNA-seq 的分析流程，包括质控、比对和差异表达分析。'), false)
})

test('isAttachmentFocusedRequest skips web search only for file-focused requests', () => {
  assert.equal(isAttachmentFocusedRequest('分析文件'), true)
  assert.equal(isAttachmentFocusedRequest('帮我总结这个附件'), true)
  assert.equal(isAttachmentFocusedRequest('分析这个PDF，并联网搜索最新的2026年文献'), false)
  assert.equal(isAttachmentFocusedRequest('搜索今天的新闻'), false)
})

test('jsonSafePath converts backslashes for JSON strings', () => {
  assert.equal(jsonSafePath('C:\\Users\\demo\\file.pdf'), 'C:/Users/demo/file.pdf')
  assert.equal(jsonSafePath('C:\\\\Users\\\\demo\\\\file.pdf'), 'C:/Users/demo/file.pdf')
  assert.equal(jsonSafePath('\\\\server\\share\\file.pdf'), '//server/share/file.pdf')
})

test('buildLocalToolNudge embeds the real path and a parseable pwsh example', () => {
  const path = "C:\\Users\\demo\\.dsh-community\\attachments\\v1\\files\\6e\\abc\\RNA-seq分析全流程 (1).pdf"
  const nudge = buildLocalToolNudge({ attachments: [{ name: 'RNA-seq分析全流程 (1).pdf', bytes: 15721036, localPath: path }], attempt: 1, hasWriteTool: true })
  assert.match(nudge, /RNA-seq分析全流程 \(1\)\.pdf/)
  assert.match(nudge, /C:\/Users\/demo\/\.dsh-community\/attachments/)
  assert.match(nudge, /纯文本输出协议/)
  assert.match(nudge, /不要回答“工具列表中没有 pwsh\/read”/)
  const call = /<tool_call>([\s\S]*?)<\/tool_call>/.exec(nudge)
  assert.ok(call, 'nudge should include an example tool call')
  const parsed = parseToolTag(call[1])
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].name, 'pwsh')
  const args = JSON.parse(parsed[0].arguments)
  assert.match(args.command, /pypdf/)
  assert.match(args.command, /RNA-seq分析全流程 \(1\)\.pdf/)
  assert.match(args.command, /\$f = 'C:\/Users\/demo\//)
})

test('buildLocalToolNudge falls back to the write/pwsh instruction without attachments', () => {
  const nudge = buildLocalToolNudge({ attachments: [], attempt: 1, hasWriteTool: true })
  assert.match(nudge, /write 或 pwsh/)
  assert.match(nudge, /不要声称自己没有本地文件或命令行工具/)
})

test('buildAttachmentExtractionArgs builds a runnable deterministic pwsh extraction call', () => {
  const path = "C:\\Users\\demo\\.dsh-community\\attachments\\v1\\files\\6e\\abc\\RNA-seq分析全流程 (1).pdf"
  const args = buildAttachmentExtractionArgs([{ name: 'RNA-seq分析全流程 (1).pdf', localPath: path }], 'C:\\Temp\\out.txt')
  assert.ok(args)
  assert.match(args.command, /^\$f = 'C:\/Users\/demo\/\.dsh-community\/attachments\//)
  assert.match(args.command, /\$out = 'C:\/Temp\/out\.txt'/)
  assert.match(args.command, /python\.exe/)
  assert.match(args.command, /import pypdf/)
  assert.match(args.command, /& \$py -X utf8 -c 'import pypdf,sys/)
  assert.match(args.command, /FULL_TEXT_PATH/)
  assert.doesNotMatch(args.command, /\\Users/)
  assert.equal(args.timeoutMs, 60000)
})

test('post-tool answer nudge tells the model to answer from existing tool output', () => {
  const nudge = buildPostToolAnswerNudge({ attempt: 1 })
  assert.match(nudge, /已经执行过/)
  assert.match(nudge, /不要再声称无法访问本地文件[或、]工具不可用/)
  assert.match(buildPostToolAnswerNudge({ attempt: 3 }), /只输出回答正文/)
})

test('isRefusalReply distinguishes refusals from real answers', () => {
  assert.equal(isRefusalReply('当前可用的工具列表中没有 write 或 pwsh 本地工具，因此无法直接调用它们执行文件写入或命令。'), true)
  assert.equal(isRefusalReply('I seem to be encountering an error. Can I try something else for you?'), true)
  assert.equal(isRefusalReply('这份 PDF 共 106 页，主要是肿瘤转录组 RNA-seq 分析流程。'), false)
  const meta = "It looks like your message is a truncated JSON fragment and tool-list snippet rather than a complete question, so there isn't a clear task to run from it."
  assert.equal(isRefusalReply(meta), true)
  assert.equal(needsToolNudge(meta), true)
  const metaZh = '该输入看起来是一段被截断的工具声明／协议片段（含 artifact 操作枚举、watcher_*、web_fetch、workflow、write 等），并未给出新的分析任务或目标文件。'
  assert.equal(isRefusalReply(metaZh), true)
  assert.equal(needsToolNudge(metaZh), true)
})

test('post-tool guard accepts completed-action confirmations but still catches refusals', () => {
  const done = '文件已经创建成功：C:\\Users\\demo\\Desktop\\dsh-local-agent-test.txt，内容为 LOCAL_AGENT_OK。'
  assert.equal(claimsLocalActionOrRefusal(done), true)
  assert.equal(needsToolNudge(done), true)
  assert.equal(isRefusalReply(done), true)
  assert.equal(isPostToolRefusalReply(done), false)
  const refused = '当前可用的工具列表中没有 write 或 pwsh 本地工具，因此无法写入文件。'
  assert.equal(isPostToolRefusalReply(refused), true)
  assert.equal(isPostToolRefusalReply('I seem to be encountering an error. Can I try something else for you?'), true)
  assert.equal(isPostToolRefusalReply('已完成，文件位于桌面。'), false)
})

test('findMissingOutlineChapters detects a table answer that stopped after chapter 3', () => {
  const toolText = [
    'OUTLINE (all detected headings across the whole document):',
    'P2: 零、分析前准备',
    'P2: （一）基础设施设备',
    'P6: 一、下载数据',
    'P13: 二、读取数据',
    'P15: 三、数据初步处理',
    'P32: 四、分组的问题',
    'P47: 五、整体性分析',
    'P102: 六、单基因分析',
    'P102: 一、单基因免疫浸润分析',
    'P102: 二、单基因药物敏感性分析',
  ].join('\n')
  const partial = [
    '## 文档概览',
    '| 章节 | 起始页 | 核心模块 |',
    '| --- | --- | --- |',
    '| **零、分析前准备** | P2 | 环境准备 |',
    '| **一、下载数据** | P6 | 数据库 |',
    '| **二、读取数据** | P13 | 读取数据 |',
    '| **三、数据初步处理** | P15 | 预处理 |',
    '',
  ].join('\n')
  assert.deepEqual(findMissingOutlineChapters(partial, toolText), ['四、分组的问题', '五、整体性分析', '六、单基因分析'])
  const complete = partial + '| **四、分组的问题** | P32 | 分组 |\n| **五、整体性分析** | P47 | 整体 |\n| **六、单基因分析** | P102 | 单基因 |\n'
  assert.deepEqual(findMissingOutlineChapters(complete, toolText), [])
  assert.match(buildContinuationNudge({ missing: ['四、分组的问题'], attempt: 1 }), /从断点处继续输出剩余内容/)
})

test('shouldFlushBufferedText keeps long code/HTML artifacts buffered but flushes prose', () => {
  const prose = `这是一段正常的长回答。${'内容'.repeat(1500)}`
  assert.equal(shouldFlushBufferedText(prose), true)
  const html = `<html><body>${'<div>row</div>'.repeat(400)}</body></html>`
  assert.equal(containsArtifactPayload(html), true)
  assert.equal(shouldFlushBufferedText(html), false)
  const fenced = '```python\nfrom pathlib import Path\n' + 'x = 1\n'.repeat(500) + '```'
  assert.equal(shouldFlushBufferedText(fenced), false)
  assert.equal(shouldFlushBufferedText(prose, { holdForOutline: true }), false)
  assert.equal(shouldFlushBufferedText('短的回复'), false)
})

test('buildSyntheticAttachmentCall uses describe_image for images when available', () => {
  const image = { name: 'screen.png', localPath: 'C:\\Users\\demo\\screen.png', mediaType: 'image/png' }
  const pdf = { name: 'paper.pdf', localPath: 'C:\\Users\\demo\\paper.pdf' }
  assert.equal(isImageAttachment(image), true)
  assert.equal(isImageAttachment(pdf), false)
  const call = buildSyntheticAttachmentCall({
    attachments: [image],
    toolNames: new Set(['pwsh', 'describe_image', 'capability_request']),
    requestText: '帮我看看这张截图里的报错',
  })
  assert.equal(call.name, 'describe_image')
  assert.equal(call.arguments.image, 'C:\\Users\\demo\\screen.png')
  assert.match(call.arguments.prompt, /报错/)
  const pdfCall = buildSyntheticAttachmentCall({
    attachments: [pdf, image],
    toolNames: new Set(['pwsh', 'describe_image']),
    outputPath: 'C:\\Temp\\out.txt',
  })
  assert.equal(pdfCall.name, 'pwsh')
  assert.match(pdfCall.arguments.command, /pypdf/)
  const capabilityCall = buildSyntheticAttachmentCall({
    attachments: [image],
    toolNames: new Set(['pwsh', 'capability_request']),
  })
  assert.equal(capabilityCall.name, 'capability_request')
  assert.equal(capabilityCall.arguments.capability, 'pdf-image')
  const notedCall = buildSyntheticAttachmentCall({
    attachments: [image],
    toolNames: new Set(['describe_image']),
    requestText: `[File "screen.png" (12345 bytes, sha256:${'a'.repeat(64)}): verbatim read-only copy saved at "C:\\\\Users\\\\demo\\\\screen.png". Read that path with your file tools when its contents are needed.]\n请分析这张图片`,
  })
  assert.equal(notedCall.name, 'describe_image')
  assert.equal(notedCall.arguments.prompt, '请查看这张图片并围绕用户的请求进行详细分析（提取关键文字、界面/图表信息与结论）：请分析这张图片')
  const none = buildSyntheticAttachmentCall({ attachments: [image], toolNames: new Set(['write']) })
  assert.equal(none, null)
})
