import type { AnalysisResultPayload } from '../db/storage.js';

const TECH_TAXONOMY = [
  'typescript', 'javascript', 'python', 'java', 'go', 'rust', 'c++', 'sql', 'nosql',
  'postgresql', 'mysql', 'sqlite', 'mongodb', 'redis', 'react', 'next.js', 'node.js',
  'express', 'fastapi', 'django', 'spring boot', 'docker', 'kubernetes', 'terraform',
  'aws', 'gcp', 'azure', 'ci/cd', 'github actions', 'git', 'graphql', 'rest',
  'microservices', 'kafka', 'prometheus', 'grafana', 'linux', 'oauth', 'jwt',
  'machine learning', 'pytorch', 'scikit-learn', 'pandas', 'llm', 'rag', 'langchain',
  'vitest', 'jest', 'pytest', 'unit testing', 'tailwind', 'html', 'css',
  'zod', 'grpc', 'rabbitmq', 'elasticsearch', 'helm',
];

const ACTION_VERBS = [
  'architected', 'built', 'created', 'delivered', 'designed', 'developed', 'engineered',
  'implemented', 'improved', 'launched', 'led', 'migrated', 'optimized', 'reduced',
  'scaled', 'shipped', 'streamlined', 'automated', 'verified', 'secured',
];

const STANDARD_SECTIONS = [
  { name: 'Summary / Objective', pattern: /\b(summary|objective|profile|about)\b/i },
  { name: 'Experience / Employment', pattern: /\b(experience|employment|work history|career)\b/i },
  { name: 'Projects', pattern: /\b(projects?|portfolio)\b/i },
  { name: 'Skills / Stack', pattern: /\b(skills|technologies|tech stack|competencies)\b/i },
  { name: 'Education', pattern: /\b(education|university|bachelor|master|b\.tech|m\.tech)\b/i },
];

export function extractSkills(text: string): string[] {
  const lower = text.toLowerCase();
  const found: string[] = [];
  for (const skill of TECH_TAXONOMY) {
    const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, 'i');
    if (regex.test(lower)) {
      found.push(skill);
    }
  }
  return found;
}

export function analyzeResumeDeterministic(resumeText: string, jobDescription = ''): AnalysisResultPayload {
  const cleanResume = resumeText.trim();
  const cleanJd = jobDescription.trim();

  const resumeSkills = extractSkills(cleanResume);
  const jdSkills = cleanJd ? extractSkills(cleanJd) : [];

  let matchedSkills: string[];
  let missingSkills: string[];
  let keywordMatchRate: number;

  if (jdSkills.length > 0) {
    const resumeSet = new Set(resumeSkills);
    matchedSkills = jdSkills.filter((s) => resumeSet.has(s));
    missingSkills = jdSkills.filter((s) => !resumeSet.has(s));
    keywordMatchRate = Math.round((matchedSkills.length / jdSkills.length) * 100);
  } else {
    matchedSkills = resumeSkills;
    const coreBenchmarks = ['docker', 'kubernetes', 'postgresql', 'ci/cd', 'unit testing', 'typescript'];
    const resumeSet = new Set(resumeSkills);
    missingSkills = coreBenchmarks.filter((s) => !resumeSet.has(s)).slice(0, 5);
    keywordMatchRate = Math.min(100, Math.round((resumeSkills.length / 8) * 100));
  }

  const metricMatches = cleanResume.match(/\b\d+(?:\.\d+)?(?:%|x|ms|s|k|m|gb|mb|\+)(?=$|[^a-z0-9])/gi) ?? [];
  const lower = cleanResume.toLowerCase();
  const actionCount = ACTION_VERBS.filter((v) => lower.includes(v)).length;
  const quantificationScore = Math.min(100, metricMatches.length * 14 + actionCount * 6);

  const presentSections = STANDARD_SECTIONS.filter((sec) => sec.pattern.test(cleanResume)).map((s) => s.name);
  const missingSections = STANDARD_SECTIONS.filter((sec) => !sec.pattern.test(cleanResume)).map((s) => s.name);
  const sectionScore = Math.round((presentSections.length / STANDARD_SECTIONS.length) * 100);

  const wordCount = cleanResume.split(/\s+/).filter(Boolean).length;
  const lengthScore = wordCount >= 180 && wordCount <= 1100 ? 100 : wordCount >= 80 ? 70 : 40;

  const atsScore = Math.min(
    100,
    Math.max(15, Math.round(keywordMatchRate * 0.45 + quantificationScore * 0.25 + sectionScore * 0.2 + lengthScore * 0.1)),
  );

  const strengths: string[] = [];
  if (matchedSkills.length > 0) {
    strengths.push(`Verified technical alignment on ${matchedSkills.slice(0, 6).join(', ')}.`);
  }
  if (metricMatches.length >= 2) {
    strengths.push(`Includes ${metricMatches.length} quantified outcome indicator(s) demonstrating measurable impact.`);
  }
  if (presentSections.length >= 4) {
    strengths.push(`Clear ATS-friendly section hierarchy (${presentSections.join(', ')}).`);
  }
  if (strengths.length === 0) {
    strengths.push('Contains structured plain-text content parseable by automated ATS engines.');
  }

  const recommendations: string[] = [];
  if (missingSkills.length > 0) {
    recommendations.push(`Incorporate verified experience for missing keywords: ${missingSkills.slice(0, 6).join(', ')}.`);
  }
  if (metricMatches.length < 3) {
    recommendations.push('Quantify achievements with concrete latency, throughput, revenue, or percentage metrics.');
  }
  if (missingSections.length > 0) {
    recommendations.push(`Add standard ATS section headings: ${missingSections.join(', ')}.`);
  }
  if (wordCount < 180) {
    recommendations.push('Expand project bullet points to detail architecture decisions, testing strategy, and outcomes.');
  }

  const summary =
    atsScore >= 80
      ? `Strong ATS readiness (${atsScore}/100) across ${wordCount} words with ${matchedSkills.length} recognized technical skills.`
      : atsScore >= 55
        ? `Moderate ATS readiness (${atsScore}/100) across ${wordCount} words; closing skill-keyword and impact-metric gaps will raise screening pass rate.`
        : `Low ATS readiness (${atsScore}/100); add structured headings, role-specific keywords, and measurable engineering metrics.`;

  const jobFit = cleanJd
    ? `Matched ${matchedSkills.length}/${Math.max(1, jdSkills.length)} target job-description competencies (${keywordMatchRate}% keyword coverage).`
    : `Evaluated against general full-stack & cloud production benchmarks (${matchedSkills.length} verified technical competencies detected).`;

  return {
    atsScore,
    keywordMatchRate,
    quantificationScore,
    sectionScore,
    matchedSkills,
    missingSkills,
    strengths,
    recommendations,
    summary,
    jobFit,
    provider: 'deterministic-ats',
    source: 'deterministic',
  };
}
