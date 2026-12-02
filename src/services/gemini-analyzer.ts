import { z } from 'zod';
import type { AnalysisResultPayload } from '../db/storage.js';
import { logger } from '../shared/logger.js';
import { analyzeResumeDeterministic } from './ats-engine.js';

const AiFeedbackSchema = z.object({
  summary: z.string().min(10).max(1000),
  strengths: z.array(z.string().min(4).max(300)).min(1).max(6),
  recommendations: z.array(z.string().min(4).max(300)).min(1).max(6),
  missingSkills: z.array(z.string().min(1).max(60)).max(12).optional(),
  jobFit: z.string().min(10).max(600),
});

export interface AnalyzerOptions {
  geminiApiKey?: string;
  geminiModel?: string;
  groqApiKey?: string;
  fetchImpl?: typeof fetch;
}

export async function analyzeResumeWithAi(
  resumeText: string,
  jobDescription = '',
  opts: AnalyzerOptions = {},
): Promise<AnalysisResultPayload> {
  const baseline = analyzeResumeDeterministic(resumeText, jobDescription);
  const fetchFn = opts.fetchImpl ?? fetch;
  const geminiKey = opts.geminiApiKey?.trim();
  const groqKey = opts.groqApiKey?.trim();

  if (!geminiKey && !groqKey) {
    return baseline;
  }

  const endpoint = geminiKey
    ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
    : 'https://api.groq.com/openai/v1/chat/completions';
  const apiKey = geminiKey || groqKey || '';
  const model = geminiKey ? opts.geminiModel || 'gemini-3.5-flash-lite' : 'llama-3.3-70b-versatile';
  const providerLabel = geminiKey ? `gemini:${model}` : `groq:${model}`;

  const systemPrompt =
    'You are an executive ATS & Engineering Hiring Reviewer. Return STRICT JSON only matching schema: ' +
    '{"summary":string,"strengths":string[],"recommendations":string[],"missingSkills":string[],"jobFit":string}. ' +
    'Never invent experience not present in the resume.';

  const userPayload = JSON.stringify({
    baselineMetrics: {
      atsScore: baseline.atsScore,
      keywordMatchRate: baseline.keywordMatchRate,
      matchedSkills: baseline.matchedSkills,
      missingSkills: baseline.missingSkills,
    },
    resumeExcerpt: resumeText.slice(0, 6000),
    jobDescriptionExcerpt: jobDescription.slice(0, 3000),
  });

  try {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        response_format: { type: 'json_object' },
        temperature: 0.2,
        max_tokens: 900,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPayload },
        ],
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      logger.warn('ai_analyzer_http_fallback', { provider: providerLabel, status: res.status });
      return baseline;
    }

    const raw = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = raw.choices?.[0]?.message?.content;
    if (!text) return baseline;

    const parsed = AiFeedbackSchema.safeParse(JSON.parse(text));
    if (!parsed.success) {
      logger.warn('ai_analyzer_schema_fallback', { provider: providerLabel });
      return baseline;
    }

    return {
      ...baseline,
      summary: parsed.data.summary,
      strengths: parsed.data.strengths,
      recommendations: parsed.data.recommendations,
      missingSkills: parsed.data.missingSkills?.length ? parsed.data.missingSkills : baseline.missingSkills,
      jobFit: parsed.data.jobFit,
      provider: providerLabel,
      source: 'ai',
    };
  } catch (err) {
    logger.warn('ai_analyzer_exception_fallback', {
      provider: providerLabel,
      reason: err instanceof Error ? err.message : String(err),
    });
    return baseline;
  }
}
