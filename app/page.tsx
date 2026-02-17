'use client'

import React, { useState, useCallback, useRef, useMemo } from 'react'
import { callAIAgent } from '@/lib/aiAgent'
import { useLyzrAgentEvents } from '@/lib/lyzrAgentEvents'
import { AgentActivityPanel } from '@/components/AgentActivityPanel'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { ScrollArea } from '@/components/ui/scroll-area'
import { VscDiff, VscCode, VscWarning, VscError, VscInfo, VscLightbulb, VscCheck, VscChevronDown, VscChevronUp, VscCloudUpload, VscExport, VscLoading } from 'react-icons/vsc'
import { HiPlus, HiMinus, HiPencil } from 'react-icons/hi'

// ============================================================
// CONSTANTS
// ============================================================

const AGENT_ID = '69949e2718d02cdc91911aca'

const LANGUAGES = [
  'JavaScript', 'TypeScript', 'Python', 'Java', 'Go', 'Rust',
  'C++', 'C#', 'Ruby', 'PHP', 'Swift', 'Kotlin', 'HTML', 'CSS', 'SQL',
]

const FILE_EXTENSIONS = '.js,.ts,.py,.java,.go,.rs,.cpp,.cs,.rb,.php,.swift,.kt,.html,.css,.sql,.jsx,.tsx,.mjs,.cjs'

const SAMPLE_ORIGINAL = `function calculateTotal(items) {
  var total = 0;
  for (var i = 0; i <= items.length; i++) {
    total += items[i].price;
  }
  return total;
}

function formatCurrency(amount) {
  return "$" + amount;
}

function getDiscount(total) {
  if (total > 100)
    return total * 0.1;
  return 0;
}`

const SAMPLE_MODIFIED = `function calculateTotal(items) {
  if (!Array.isArray(items)) {
    throw new TypeError('Items must be an array');
  }
  let total = 0;
  for (let i = 0; i < items.length; i++) {
    const price = items[i]?.price ?? 0;
    total += price;
  }
  return total;
}

function formatCurrency(amount, locale = 'en-US') {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
  }).format(amount);
}

function getDiscount(total, tier = 'standard') {
  const discounts = {
    standard: 0.1,
    premium: 0.15,
    vip: 0.2,
  };
  if (total > 100) {
    return total * (discounts[tier] || discounts.standard);
  }
  return 0;
}

function applyDiscount(total, discount) {
  return Math.max(0, total - discount);
}`

// ============================================================
// TYPES
// ============================================================

interface DiffLine {
  type: 'added' | 'removed' | 'unchanged'
  content: string
  originalLineNumber: number | null
  modifiedLineNumber: number | null
}

interface DiffResult {
  lines: DiffLine[]
  stats: { additions: number; deletions: number; modifications: number }
}

interface BugEntry {
  severity?: string
  description?: string
  location?: string
  suggestion?: string
}

interface BreakingChange {
  change?: string
  impact?: string
  migration_hint?: string
}

interface ImpactAssessment {
  level?: string
  summary?: string
  backward_compatible?: boolean
  performance_impact?: string
}

interface SuggestionEntry {
  type?: string
  description?: string
  priority?: string
}

interface AnalysisData {
  change_summary: string
  potential_bugs: BugEntry[]
  breaking_changes: BreakingChange[]
  impact_assessment: ImpactAssessment
  suggestions: SuggestionEntry[]
}

// ============================================================
// DIFF ALGORITHM - LCS-based line diff
// ============================================================

function computeLCS(a: string[], b: string[]): number[][] {
  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1])
      }
    }
  }
  return dp
}

function computeDiff(original: string, modified: string): DiffResult {
  const origLines = original.split('\n')
  const modLines = modified.split('\n')

  const dp = computeLCS(origLines, modLines)
  const tempLines: DiffLine[] = []
  let i = origLines.length
  let j = modLines.length

  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && origLines[i - 1] === modLines[j - 1]) {
      tempLines.push({
        type: 'unchanged',
        content: origLines[i - 1],
        originalLineNumber: i,
        modifiedLineNumber: j,
      })
      i--
      j--
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      tempLines.push({
        type: 'added',
        content: modLines[j - 1],
        originalLineNumber: null,
        modifiedLineNumber: j,
      })
      j--
    } else if (i > 0) {
      tempLines.push({
        type: 'removed',
        content: origLines[i - 1],
        originalLineNumber: i,
        modifiedLineNumber: null,
      })
      i--
    }
  }

  tempLines.reverse()

  let additions = 0
  let deletions = 0
  for (const line of tempLines) {
    if (line.type === 'added') additions++
    if (line.type === 'removed') deletions++
  }

  // Estimate modifications as min(adjacent remove/add pairs)
  let mods = 0
  for (let k = 0; k < tempLines.length - 1; k++) {
    if (tempLines[k].type === 'removed' && tempLines[k + 1].type === 'added') {
      mods++
      k++
    }
  }

  return {
    lines: tempLines,
    stats: { additions, deletions, modifications: mods },
  }
}

// ============================================================
// MARKDOWN RENDERER
// ============================================================

function formatInline(text: string) {
  const parts = text.split(/\*\*(.*?)\*\*/g)
  if (parts.length === 1) return text
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <strong key={idx} className="font-semibold">{part}</strong>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  )
}

function renderMarkdown(text: string) {
  if (!text) return null
  return (
    <div className="space-y-2">
      {text.split('\n').map((line, i) => {
        if (line.startsWith('### '))
          return <h4 key={i} className="font-semibold text-sm mt-3 mb-1">{line.slice(4)}</h4>
        if (line.startsWith('## '))
          return <h3 key={i} className="font-semibold text-base mt-3 mb-1">{line.slice(3)}</h3>
        if (line.startsWith('# '))
          return <h2 key={i} className="font-bold text-lg mt-4 mb-2">{line.slice(2)}</h2>
        if (line.startsWith('- ') || line.startsWith('* '))
          return <li key={i} className="ml-4 list-disc text-sm">{formatInline(line.slice(2))}</li>
        if (/^\d+\.\s/.test(line))
          return <li key={i} className="ml-4 list-decimal text-sm">{formatInline(line.replace(/^\d+\.\s/, ''))}</li>
        if (!line.trim()) return <div key={i} className="h-1" />
        return <p key={i} className="text-sm">{formatInline(line)}</p>
      })}
    </div>
  )
}

// ============================================================
// COLOR HELPERS
// ============================================================

function severityColor(severity: string): string {
  const s = (severity ?? '').toLowerCase()
  if (s === 'critical') return 'bg-[hsl(338,95%,55%)] text-white'
  if (s === 'high') return 'bg-[hsl(35,100%,50%)] text-black'
  if (s === 'medium') return 'bg-[hsl(52,100%,62%)] text-black'
  if (s === 'low') return 'bg-[hsl(80,80%,50%)] text-black'
  return 'bg-muted text-muted-foreground'
}

function priorityColor(priority: string): string {
  const p = (priority ?? '').toLowerCase()
  if (p === 'high' || p === 'critical') return 'bg-[hsl(338,95%,55%)] text-white'
  if (p === 'medium') return 'bg-[hsl(52,100%,62%)] text-black'
  if (p === 'low') return 'bg-[hsl(80,80%,50%)] text-black'
  return 'bg-muted text-muted-foreground'
}

function impactLevelColor(level: string): string {
  const l = (level ?? '').toLowerCase()
  if (l === 'critical' || l === 'high') return 'bg-[hsl(338,95%,55%)] text-white'
  if (l === 'medium' || l === 'moderate') return 'bg-[hsl(52,100%,62%)] text-black'
  if (l === 'low' || l === 'minimal') return 'bg-[hsl(80,80%,50%)] text-black'
  return 'bg-[hsl(190,81%,67%)] text-black'
}

function diffLineBg(type: string): string {
  if (type === 'added') return 'bg-[hsla(80,80%,50%,0.12)]'
  if (type === 'removed') return 'bg-[hsla(338,95%,55%,0.12)]'
  return ''
}

function diffLineTextColor(type: string): string {
  if (type === 'added') return 'text-[#A6E22E]'
  if (type === 'removed') return 'text-[#F92672]'
  return 'text-foreground'
}

function diffPrefix(type: string): string {
  if (type === 'added') return '+'
  if (type === 'removed') return '-'
  return ' '
}

// ============================================================
// SUB-COMPONENTS
// ============================================================

function SplitDiffView({ diff }: { diff: DiffResult }) {
  const originalLines = diff.lines.filter(l => l.type === 'removed' || l.type === 'unchanged')
  const modifiedLines = diff.lines.filter(l => l.type === 'added' || l.type === 'unchanged')

  return (
    <div className="flex flex-1 gap-0 overflow-hidden border border-border">
      <div className="flex-1 flex flex-col border-r border-border min-w-0">
        <div className="px-3 py-2 bg-secondary border-b border-border flex items-center gap-2 shrink-0">
          <span className="text-xs font-mono tracking-widest text-muted-foreground">ORIGINAL</span>
          <Badge variant="outline" className="text-[10px] border-[#F92672] text-[#F92672]">{diff.stats.deletions} removed</Badge>
        </div>
        <ScrollArea className="flex-1">
          <div className="font-mono text-xs leading-relaxed">
            {originalLines.map((line, idx) => (
              <div key={idx} className={`flex ${diffLineBg(line.type)} min-h-[22px]`}>
                <span className="w-10 shrink-0 text-right pr-2 select-none text-muted-foreground border-r border-border">{line.originalLineNumber ?? ''}</span>
                <span className={`pl-2 pr-2 whitespace-pre ${diffLineTextColor(line.type)}`}>{line.content}</span>
              </div>
            ))}
          </div>
        </ScrollArea>
      </div>
      <div className="flex-1 flex flex-col min-w-0">
        <div className="px-3 py-2 bg-secondary border-b border-border flex items-center gap-2 shrink-0">
          <span className="text-xs font-mono tracking-widest text-muted-foreground">MODIFIED</span>
          <Badge variant="outline" className="text-[10px] border-[#A6E22E] text-[#A6E22E]">{diff.stats.additions} added</Badge>
        </div>
        <ScrollArea className="flex-1">
          <div className="font-mono text-xs leading-relaxed">
            {modifiedLines.map((line, idx) => (
              <div key={idx} className={`flex ${diffLineBg(line.type)} min-h-[22px]`}>
                <span className="w-10 shrink-0 text-right pr-2 select-none text-muted-foreground border-r border-border">{line.modifiedLineNumber ?? ''}</span>
                <span className={`pl-2 pr-2 whitespace-pre ${diffLineTextColor(line.type)}`}>{line.content}</span>
              </div>
            ))}
          </div>
        </ScrollArea>
      </div>
    </div>
  )
}

function UnifiedDiffView({ diff }: { diff: DiffResult }) {
  return (
    <div className="flex-1 flex flex-col overflow-hidden border border-border">
      <div className="px-3 py-2 bg-secondary border-b border-border flex items-center gap-4 shrink-0">
        <span className="text-xs font-mono tracking-widest text-muted-foreground">UNIFIED DIFF</span>
        <Badge variant="outline" className="text-[10px] border-[#A6E22E] text-[#A6E22E]">+{diff.stats.additions}</Badge>
        <Badge variant="outline" className="text-[10px] border-[#F92672] text-[#F92672]">-{diff.stats.deletions}</Badge>
      </div>
      <ScrollArea className="flex-1">
        <div className="font-mono text-xs leading-relaxed">
          {diff.lines.map((line, idx) => (
            <div key={idx} className={`flex ${diffLineBg(line.type)} min-h-[22px]`}>
              <span className="w-10 shrink-0 text-right pr-1 select-none text-muted-foreground border-r border-border">{line.originalLineNumber ?? ''}</span>
              <span className="w-10 shrink-0 text-right pr-1 select-none text-muted-foreground border-r border-border">{line.modifiedLineNumber ?? ''}</span>
              <span className={`w-4 shrink-0 text-center select-none ${line.type === 'added' ? 'text-[#A6E22E]' : line.type === 'removed' ? 'text-[#F92672]' : 'text-muted-foreground'}`}>{diffPrefix(line.type)}</span>
              <span className={`pl-1 pr-2 whitespace-pre ${diffLineTextColor(line.type)}`}>{line.content}</span>
            </div>
          ))}
        </div>
      </ScrollArea>
    </div>
  )
}

function AnalysisSkeleton() {
  return (
    <div className="space-y-4 p-4">
      <Skeleton className="h-6 w-48 bg-muted" />
      <Skeleton className="h-20 w-full bg-muted" />
      <Skeleton className="h-6 w-36 bg-muted" />
      <Skeleton className="h-16 w-full bg-muted" />
      <Skeleton className="h-16 w-full bg-muted" />
      <Skeleton className="h-6 w-40 bg-muted" />
      <Skeleton className="h-16 w-full bg-muted" />
    </div>
  )
}

function AnalysisResults({ data }: { data: AnalysisData }) {
  const bugs = Array.isArray(data?.potential_bugs) ? data.potential_bugs : []
  const breaking = Array.isArray(data?.breaking_changes) ? data.breaking_changes : []
  const suggestions = Array.isArray(data?.suggestions) ? data.suggestions : []
  const impact = data?.impact_assessment ?? {}

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* Change Summary */}
      <Card className="lg:col-span-2 bg-card border-border">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2 text-foreground">
            <VscInfo className="text-[#66D9EF] h-4 w-4 shrink-0" />
            Change Summary
          </CardTitle>
        </CardHeader>
        <CardContent className="text-foreground">
          {renderMarkdown(data?.change_summary ?? 'No summary available.')}
        </CardContent>
      </Card>

      {/* Potential Bugs */}
      <Card className="bg-card border-border">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2 text-foreground">
            <VscWarning className="text-[#F92672] h-4 w-4 shrink-0" />
            Potential Bugs
            <Badge variant="outline" className="text-[10px] ml-auto">{bugs.length}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {bugs.length === 0 ? (
            <p className="text-sm text-muted-foreground flex items-center gap-2">
              <VscCheck className="text-[#A6E22E]" /> No bugs detected
            </p>
          ) : (
            <div className="space-y-3">
              {bugs.map((bug, idx) => (
                <div key={idx} className="p-3 bg-secondary border border-border">
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <Badge className={`text-[10px] ${severityColor(bug?.severity ?? '')}`}>{bug?.severity ?? 'unknown'}</Badge>
                    {bug?.location && <span className="text-xs font-mono text-[#AE81FF]">{bug.location}</span>}
                  </div>
                  <p className="text-sm text-foreground mb-1">{bug?.description ?? ''}</p>
                  {bug?.suggestion && (
                    <p className="text-xs text-muted-foreground mt-1">
                      <span className="text-[#A6E22E] font-semibold">Fix: </span>{bug.suggestion}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Breaking Changes */}
      <Card className="bg-card border-border">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2 text-foreground">
            <VscError className="text-[#F92672] h-4 w-4 shrink-0" />
            Breaking Changes
            <Badge variant="outline" className="text-[10px] ml-auto">{breaking.length}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {breaking.length === 0 ? (
            <p className="text-sm text-muted-foreground flex items-center gap-2">
              <VscCheck className="text-[#A6E22E]" /> No breaking changes
            </p>
          ) : (
            <div className="space-y-3">
              {breaking.map((bc, idx) => (
                <div key={idx} className="p-3 bg-secondary border border-border">
                  <p className="text-sm font-medium text-[#FD971F] mb-1">{bc?.change ?? ''}</p>
                  <p className="text-sm text-foreground">{bc?.impact ?? ''}</p>
                  {bc?.migration_hint && (
                    <p className="text-xs text-muted-foreground mt-1">
                      <span className="text-[#66D9EF] font-semibold">Migration: </span>{bc.migration_hint}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Impact Assessment */}
      <Card className="bg-card border-border">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2 text-foreground">
            <VscInfo className="text-[#66D9EF] h-4 w-4 shrink-0" />
            Impact Assessment
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            <div className="flex items-center gap-3 flex-wrap">
              <span className="text-xs text-muted-foreground">Level:</span>
              <Badge className={`text-[10px] ${impactLevelColor(impact?.level ?? '')}`}>{impact?.level ?? 'N/A'}</Badge>
              <span className="text-xs text-muted-foreground ml-2">Backward Compatible:</span>
              {impact?.backward_compatible === true ? (
                <Badge className="text-[10px] bg-[hsl(80,80%,50%)] text-black flex items-center gap-1"><VscCheck className="h-3 w-3" />Yes</Badge>
              ) : impact?.backward_compatible === false ? (
                <Badge className="text-[10px] bg-[hsl(338,95%,55%)] text-white">No</Badge>
              ) : (
                <Badge variant="outline" className="text-[10px]">Unknown</Badge>
              )}
            </div>
            {impact?.summary && (
              <div>
                <p className="text-xs text-muted-foreground mb-1">Summary</p>
                <p className="text-sm text-foreground">{impact.summary}</p>
              </div>
            )}
            {impact?.performance_impact && (
              <div>
                <p className="text-xs text-muted-foreground mb-1">Performance Impact</p>
                <p className="text-sm text-foreground">{impact.performance_impact}</p>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Suggestions */}
      <Card className="bg-card border-border">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2 text-foreground">
            <VscLightbulb className="text-[#A6E22E] h-4 w-4 shrink-0" />
            Suggestions
            <Badge variant="outline" className="text-[10px] ml-auto">{suggestions.length}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {suggestions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No suggestions.</p>
          ) : (
            <div className="space-y-3">
              {suggestions.map((sug, idx) => (
                <div key={idx} className="p-3 bg-secondary border border-border">
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    {sug?.type && <Badge variant="outline" className="text-[10px] border-[#66D9EF] text-[#66D9EF]">{sug.type}</Badge>}
                    {sug?.priority && <Badge className={`text-[10px] ${priorityColor(sug.priority)}`}>{sug.priority}</Badge>}
                  </div>
                  <p className="text-sm text-foreground">{sug?.description ?? ''}</p>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

// ============================================================
// MAIN PAGE COMPONENT
// ============================================================

export default function Page() {
  // Core state
  const [originalCode, setOriginalCode] = useState('')
  const [modifiedCode, setModifiedCode] = useState('')
  const [language, setLanguage] = useState('JavaScript')
  const [viewMode, setViewMode] = useState<'split' | 'unified'>('split')
  const [sampleData, setSampleData] = useState(false)

  // Analysis state
  const [showAnalysis, setShowAnalysis] = useState(false)
  const [analysisCollapsed, setAnalysisCollapsed] = useState(false)
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [analysisData, setAnalysisData] = useState<AnalysisData | null>(null)
  const [analysisError, setAnalysisError] = useState<string | null>(null)

  // Agent activity
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [showActivityPanel, setShowActivityPanel] = useState(false)
  const agentActivity = useLyzrAgentEvents(sessionId)

  // File input refs
  const originalFileRef = useRef<HTMLInputElement>(null)
  const modifiedFileRef = useRef<HTMLInputElement>(null)

  // Effective code content (sample or user input)
  const effectiveOriginal = sampleData && !originalCode ? SAMPLE_ORIGINAL : originalCode
  const effectiveModified = sampleData && !modifiedCode ? SAMPLE_MODIFIED : modifiedCode

  // Compute diff
  const diff = useMemo(() => {
    if (!effectiveOriginal && !effectiveModified) {
      return { lines: [], stats: { additions: 0, deletions: 0, modifications: 0 } }
    }
    return computeDiff(effectiveOriginal, effectiveModified)
  }, [effectiveOriginal, effectiveModified])

  // Toggle sample data
  const handleSampleToggle = useCallback((checked: boolean) => {
    setSampleData(checked)
    if (checked) {
      setOriginalCode('')
      setModifiedCode('')
      setLanguage('JavaScript')
    }
  }, [])

  // File upload handler
  const handleFileUpload = useCallback((target: 'original' | 'modified', file: File) => {
    const reader = new FileReader()
    reader.onload = (e) => {
      const text = e.target?.result as string
      if (target === 'original') {
        setOriginalCode(text)
      } else {
        setModifiedCode(text)
      }
      setSampleData(false)
    }
    reader.readAsText(file)
  }, [])

  const onOriginalFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) handleFileUpload('original', file)
    e.target.value = ''
  }, [handleFileUpload])

  const onModifiedFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) handleFileUpload('modified', file)
    e.target.value = ''
  }, [handleFileUpload])

  // AI Analysis
  const handleAnalyze = useCallback(async () => {
    const origText = sampleData && !originalCode ? SAMPLE_ORIGINAL : originalCode
    const modText = sampleData && !modifiedCode ? SAMPLE_MODIFIED : modifiedCode

    if (!origText.trim() || !modText.trim()) {
      setAnalysisError('Please provide both original and modified code before analyzing.')
      setShowAnalysis(true)
      return
    }

    setIsAnalyzing(true)
    setAnalysisError(null)
    setShowAnalysis(true)
    setAnalysisCollapsed(false)
    setAnalysisData(null)
    agentActivity.setProcessing(true)

    const message = `Programming Language: ${language}

ORIGINAL CODE:
\`\`\`${language.toLowerCase()}
${origText}
\`\`\`

MODIFIED CODE:
\`\`\`${language.toLowerCase()}
${modText}
\`\`\`

Please analyze the differences between the original and modified code. Provide:
1. A comprehensive change summary
2. Potential bugs or issues introduced
3. Any breaking changes
4. Impact assessment
5. Improvement suggestions`

    try {
      const result = await callAIAgent(message, AGENT_ID)

      if (result?.session_id) {
        setSessionId(result.session_id)
        setShowActivityPanel(true)
      }

      if (result?.success && result?.response?.result) {
        let parsed = result.response.result
        if (typeof parsed === 'string') {
          try {
            parsed = JSON.parse(parsed)
          } catch {
            try {
              const { default: parseLLMJson } = await import('@/lib/jsonParser')
              parsed = parseLLMJson(parsed)
            } catch {
              parsed = {}
            }
          }
        }

        setAnalysisData({
          change_summary: parsed?.change_summary ?? '',
          potential_bugs: Array.isArray(parsed?.potential_bugs) ? parsed.potential_bugs : [],
          breaking_changes: Array.isArray(parsed?.breaking_changes) ? parsed.breaking_changes : [],
          impact_assessment: parsed?.impact_assessment ?? { level: 'unknown', summary: '', backward_compatible: true, performance_impact: '' },
          suggestions: Array.isArray(parsed?.suggestions) ? parsed.suggestions : [],
        })
      } else {
        setAnalysisError(result?.error ?? 'Failed to analyze diff. Please try again.')
      }
    } catch {
      setAnalysisError('An error occurred while analyzing. Please try again.')
    } finally {
      setIsAnalyzing(false)
      agentActivity.setProcessing(false)
    }
  }, [originalCode, modifiedCode, language, sampleData, agentActivity])

  // Export diff
  const handleExport = useCallback(() => {
    const origText = sampleData && !originalCode ? SAMPLE_ORIGINAL : originalCode
    const modText = sampleData && !modifiedCode ? SAMPLE_MODIFIED : modifiedCode

    if (!origText && !modText) return

    const currentDiff = computeDiff(origText, modText)
    const now = new Date()
    const dateStr = now.toISOString().split('T')[0]
    const timeStr = now.toLocaleTimeString()

    let report = `CodeDiff Tracker - Diff Report\n`
    report += `${'='.repeat(50)}\n`
    report += `Date: ${dateStr} ${timeStr}\n`
    report += `Language: ${language}\n`
    report += `${'='.repeat(50)}\n\n`
    report += `--- Stats ---\n`
    report += `Additions: ${currentDiff.stats.additions}\n`
    report += `Deletions: ${currentDiff.stats.deletions}\n`
    report += `Modifications: ${currentDiff.stats.modifications}\n\n`
    report += `--- Unified Diff ---\n`
    for (const line of currentDiff.lines) {
      const prefix = diffPrefix(line.type)
      report += `${prefix} ${line.content}\n`
    }

    if (analysisData) {
      report += `\n${'='.repeat(50)}\n`
      report += `--- AI Analysis ---\n\n`
      report += `Change Summary:\n${analysisData.change_summary}\n\n`

      if (analysisData.potential_bugs.length > 0) {
        report += `Potential Bugs:\n`
        for (const bug of analysisData.potential_bugs) {
          report += `  [${bug?.severity ?? 'unknown'}] ${bug?.description ?? ''}\n`
          if (bug?.location) report += `    Location: ${bug.location}\n`
          if (bug?.suggestion) report += `    Fix: ${bug.suggestion}\n`
        }
        report += '\n'
      }

      if (analysisData.breaking_changes.length > 0) {
        report += `Breaking Changes:\n`
        for (const bc of analysisData.breaking_changes) {
          report += `  - ${bc?.change ?? ''}\n`
          if (bc?.impact) report += `    Impact: ${bc.impact}\n`
          if (bc?.migration_hint) report += `    Migration: ${bc.migration_hint}\n`
        }
        report += '\n'
      }

      const ia = analysisData.impact_assessment
      report += `Impact Assessment:\n`
      report += `  Level: ${ia?.level ?? 'N/A'}\n`
      report += `  Backward Compatible: ${ia?.backward_compatible ?? 'N/A'}\n`
      report += `  Summary: ${ia?.summary ?? ''}\n`
      report += `  Performance: ${ia?.performance_impact ?? ''}\n\n`

      if (analysisData.suggestions.length > 0) {
        report += `Suggestions:\n`
        for (const sug of analysisData.suggestions) {
          report += `  [${sug?.priority ?? ''}] (${sug?.type ?? ''}): ${sug?.description ?? ''}\n`
        }
      }
    }

    const blob = new Blob([report], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `codediff-report-${dateStr}.txt`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }, [originalCode, modifiedCode, language, sampleData, analysisData])

  const hasDiff = diff.lines.length > 0
  const hasCode = effectiveOriginal.trim().length > 0 || effectiveModified.trim().length > 0

  return (
    <div className="min-h-screen bg-background flex flex-col text-foreground">
      {/* Hidden file inputs */}
      <input ref={originalFileRef} type="file" accept={FILE_EXTENSIONS} className="hidden" onChange={onOriginalFileChange} />
      <input ref={modifiedFileRef} type="file" accept={FILE_EXTENSIONS} className="hidden" onChange={onModifiedFileChange} />

      {/* HEADER */}
      <header className="flex items-center justify-between px-4 py-3 border-b border-border bg-card shrink-0">
        <div className="flex items-center gap-2">
          <VscDiff className="h-6 w-6 text-primary" />
          <h1 className="text-lg font-bold tracking-tight text-primary font-sans">CodeDiff Tracker</h1>
        </div>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Sample Data</span>
            <Switch checked={sampleData} onCheckedChange={handleSampleToggle} />
          </div>
          <Button variant="secondary" size="sm" onClick={handleExport} disabled={!hasCode} className="gap-1">
            <VscExport className="h-3.5 w-3.5" />
            Export Diff
          </Button>
        </div>
      </header>

      {/* CONTROLS BAR */}
      <div className="flex items-center gap-3 px-4 py-2 border-b border-border bg-card shrink-0 flex-wrap">
        <Select value={language} onValueChange={setLanguage}>
          <SelectTrigger className="w-36 h-8 text-xs bg-secondary border-border">
            <SelectValue placeholder="Language" />
          </SelectTrigger>
          <SelectContent className="bg-popover border-border">
            {LANGUAGES.map(lang => (
              <SelectItem key={lang} value={lang} className="text-xs">{lang}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="flex border border-border">
          <Button variant={viewMode === 'split' ? 'default' : 'ghost'} size="sm" className="h-8 text-xs px-3" onClick={() => setViewMode('split')}>Split</Button>
          <Button variant={viewMode === 'unified' ? 'default' : 'ghost'} size="sm" className="h-8 text-xs px-3" onClick={() => setViewMode('unified')}>Unified</Button>
        </div>

        <Button variant="outline" size="sm" className="h-8 text-xs gap-1 border-border" onClick={() => originalFileRef.current?.click()}>
          <VscCloudUpload className="h-3.5 w-3.5" />
          Upload Original
        </Button>
        <Button variant="outline" size="sm" className="h-8 text-xs gap-1 border-border" onClick={() => modifiedFileRef.current?.click()}>
          <VscCloudUpload className="h-3.5 w-3.5" />
          Upload Modified
        </Button>

        <div className="flex-1" />

        <div className="flex items-center gap-2">
          <Badge variant="outline" className="text-[10px] gap-1 border-[#A6E22E] text-[#A6E22E]">
            <HiPlus className="h-3 w-3" />
            {diff.stats.additions}
          </Badge>
          <Badge variant="outline" className="text-[10px] gap-1 border-[#F92672] text-[#F92672]">
            <HiMinus className="h-3 w-3" />
            {diff.stats.deletions}
          </Badge>
          <Badge variant="outline" className="text-[10px] gap-1 border-[#FD971F] text-[#FD971F]">
            <HiPencil className="h-3 w-3" />
            {diff.stats.modifications}
          </Badge>
        </div>

        <Button size="sm" className="h-8 text-xs gap-1 bg-primary text-primary-foreground hover:bg-primary/90" onClick={handleAnalyze} disabled={isAnalyzing}>
          {isAnalyzing ? <VscLoading className="h-3.5 w-3.5 animate-spin" /> : <VscCode className="h-3.5 w-3.5" />}
          {isAnalyzing ? 'Analyzing...' : 'Analyze Diff'}
        </Button>
      </div>

      {/* MAIN CONTENT */}
      <div className="flex-1 flex overflow-hidden">
        <main className="flex-1 flex flex-col overflow-hidden">
          {/* Diff panels or editor panels */}
          {hasDiff ? (
            <div className="flex-1 flex overflow-hidden p-4">
              {viewMode === 'split' ? <SplitDiffView diff={diff} /> : <UnifiedDiffView diff={diff} />}
            </div>
          ) : (
            <div className="flex-1 flex overflow-hidden p-4 gap-4">
              <div className="flex-1 flex flex-col border border-border">
                <div className="px-3 py-2 bg-secondary border-b border-border flex items-center justify-between shrink-0">
                  <span className="text-xs font-mono tracking-widest text-muted-foreground">ORIGINAL</span>
                  <Button variant="ghost" size="sm" className="h-6 text-[10px] gap-1 text-muted-foreground" onClick={() => originalFileRef.current?.click()}>
                    <VscCloudUpload className="h-3 w-3" />
                    Upload
                  </Button>
                </div>
                <textarea
                  className="flex-1 bg-background p-3 font-mono text-xs resize-none focus:outline-none focus:ring-1 focus:ring-ring text-foreground"
                  placeholder="Paste or upload original code here..."
                  value={originalCode}
                  onChange={(e) => { setOriginalCode(e.target.value); setSampleData(false) }}
                  spellCheck={false}
                />
              </div>
              <div className="flex-1 flex flex-col border border-border">
                <div className="px-3 py-2 bg-secondary border-b border-border flex items-center justify-between shrink-0">
                  <span className="text-xs font-mono tracking-widest text-muted-foreground">MODIFIED</span>
                  <Button variant="ghost" size="sm" className="h-6 text-[10px] gap-1 text-muted-foreground" onClick={() => modifiedFileRef.current?.click()}>
                    <VscCloudUpload className="h-3 w-3" />
                    Upload
                  </Button>
                </div>
                <textarea
                  className="flex-1 bg-background p-3 font-mono text-xs resize-none focus:outline-none focus:ring-1 focus:ring-ring text-foreground"
                  placeholder="Paste or upload modified code here..."
                  value={modifiedCode}
                  onChange={(e) => { setModifiedCode(e.target.value); setSampleData(false) }}
                  spellCheck={false}
                />
              </div>
            </div>
          )}

          {/* Edit code toggle when diff is visible */}
          {hasDiff && (
            <div className="shrink-0 border-t border-border">
              <details className="group">
                <summary className="px-4 py-2 cursor-pointer bg-secondary text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-2 select-none list-none">
                  <VscChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
                  Edit Code
                </summary>
                <div className="flex gap-4 p-4">
                  <div className="flex-1 flex flex-col border border-border">
                    <div className="px-3 py-1 bg-secondary border-b border-border shrink-0">
                      <span className="text-[10px] font-mono tracking-widest text-muted-foreground">ORIGINAL</span>
                    </div>
                    <textarea
                      className="bg-background p-2 font-mono text-xs resize-none focus:outline-none min-h-[120px] max-h-[200px] text-foreground"
                      value={sampleData && !originalCode ? SAMPLE_ORIGINAL : originalCode}
                      onChange={(e) => { setOriginalCode(e.target.value); setSampleData(false) }}
                      spellCheck={false}
                    />
                  </div>
                  <div className="flex-1 flex flex-col border border-border">
                    <div className="px-3 py-1 bg-secondary border-b border-border shrink-0">
                      <span className="text-[10px] font-mono tracking-widest text-muted-foreground">MODIFIED</span>
                    </div>
                    <textarea
                      className="bg-background p-2 font-mono text-xs resize-none focus:outline-none min-h-[120px] max-h-[200px] text-foreground"
                      value={sampleData && !modifiedCode ? SAMPLE_MODIFIED : modifiedCode}
                      onChange={(e) => { setModifiedCode(e.target.value); setSampleData(false) }}
                      spellCheck={false}
                    />
                  </div>
                </div>
              </details>
            </div>
          )}

          {/* ANALYSIS PANEL */}
          {showAnalysis && (
            <div className="shrink-0 border-t border-border bg-card max-h-[50vh] flex flex-col">
              <button
                onClick={() => setAnalysisCollapsed(!analysisCollapsed)}
                className="flex items-center justify-between px-4 py-2 bg-secondary hover:bg-muted transition-colors shrink-0"
              >
                <div className="flex items-center gap-2">
                  <VscLightbulb className="h-4 w-4 text-[#A6E22E]" />
                  <span className="text-sm font-semibold text-foreground">AI Analysis</span>
                  {isAnalyzing && <VscLoading className="h-3 w-3 animate-spin text-primary" />}
                </div>
                {analysisCollapsed ? <VscChevronDown className="h-4 w-4 text-muted-foreground" /> : <VscChevronUp className="h-4 w-4 text-muted-foreground" />}
              </button>
              {!analysisCollapsed && (
                <ScrollArea className="flex-1 p-4">
                  {isAnalyzing ? (
                    <AnalysisSkeleton />
                  ) : analysisError ? (
                    <div className="p-4 bg-[hsla(338,95%,55%,0.1)] border border-[hsla(338,95%,55%,0.3)]">
                      <div className="flex items-center gap-2 mb-2">
                        <VscError className="h-4 w-4 text-[#F92672]" />
                        <span className="text-sm font-semibold text-[#F92672]">Analysis Error</span>
                      </div>
                      <p className="text-sm text-foreground">{analysisError}</p>
                    </div>
                  ) : analysisData ? (
                    <AnalysisResults data={analysisData} />
                  ) : null}
                </ScrollArea>
              )}
            </div>
          )}
        </main>

        {/* AGENT ACTIVITY SIDEBAR */}
        {showActivityPanel && (
          <div className="w-80 shrink-0 border-l border-border overflow-hidden">
            <AgentActivityPanel
              isConnected={agentActivity.isConnected}
              events={agentActivity.events}
              thinkingEvents={agentActivity.thinkingEvents}
              lastThinkingMessage={agentActivity.lastThinkingMessage}
              activeAgentId={agentActivity.activeAgentId}
              activeAgentName={agentActivity.activeAgentName}
              isProcessing={agentActivity.isProcessing}
              className="h-full border-0 rounded-none"
            />
          </div>
        )}
      </div>

      {/* FOOTER */}
      <footer className="shrink-0 px-4 py-2 border-t border-border bg-card flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className={`h-2 w-2 ${isAnalyzing ? 'bg-[#A6E22E] animate-pulse' : 'bg-muted-foreground'}`} />
            <span className="text-[10px] font-mono text-muted-foreground">Code Diff Analyzer Agent</span>
            <span className="text-[10px] font-mono text-muted-foreground/50">{AGENT_ID}</span>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" className="h-6 text-[10px] text-muted-foreground" onClick={() => setShowActivityPanel(prev => !prev)}>
            {showActivityPanel ? 'Hide' : 'Show'} Agent Activity
          </Button>
          <span className="text-[10px] text-muted-foreground">CodeDiff Tracker v1.0</span>
        </div>
      </footer>
    </div>
  )
}
