import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

export class ResumeParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResumeParseError';
  }
}

export async function extractTextFromUpload(opts: {
  fileName?: string;
  mimeType?: string;
  fileBase64?: string;
  resumeText?: string;
  maxBytes?: number;
}): Promise<{ text: string; fileName: string }> {
  const maxBytes = opts.maxBytes ?? 10 * 1024 * 1024;
  const cleanName = (opts.fileName?.trim() || 'resume.txt').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);

  if (opts.resumeText && opts.resumeText.trim().length > 0) {
    const trimmed = opts.resumeText.trim();
    if (Buffer.byteLength(trimmed, 'utf8') > maxBytes) {
      throw new ResumeParseError('Resume text exceeds maximum size limit (10MB)');
    }
    return { text: trimmed, fileName: cleanName };
  }

  if (!opts.fileBase64) {
    throw new ResumeParseError('Provide either resumeText or fileBase64 content');
  }

  const normalizedB64 = opts.fileBase64.includes(',')
    ? opts.fileBase64.slice(opts.fileBase64.indexOf(',') + 1)
    : opts.fileBase64;
  const buf = Buffer.from(normalizedB64, 'base64');
  if (buf.length === 0) {
    throw new ResumeParseError('Uploaded file payload is empty');
  }
  if (buf.length > maxBytes) {
    throw new ResumeParseError('Uploaded file exceeds maximum allowed size (10MB)');
  }

  const isPdf = cleanName.toLowerCase().endsWith('.pdf') || opts.mimeType === 'application/pdf' || buf.subarray(0, 4).toString('ascii') === '%PDF';
  if (!isPdf) {
    const decoded = buf.toString('utf8').replace(/\0/g, '').trim();
    if (decoded.length < 20) {
      throw new ResumeParseError('Plain-text upload is too short to extract meaningful resume content');
    }
    return { text: decoded, fileName: cleanName };
  }

  let doc;
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buf),
      useSystemFonts: false,
      disableFontFace: true,
      verbosity: 0,
    });
    doc = await loadingTask.promise;
  } catch (err) {
    throw new ResumeParseError(
      `Invalid or unreadable PDF upload: ${err instanceof Error ? err.message : 'corrupt structure'}`,
    );
  }
  try {
    const pages: string[] = [];
    const maxPages = Math.min(doc.numPages, 25);
    for (let i = 1; i <= maxPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const pageText = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (pageText) pages.push(pageText);
    }
    const merged = pages.join('\n').trim();
    if (merged.length < 20) {
      throw new ResumeParseError('Could not extract readable text from PDF (scanned images require text/OCR input)');
    }
    return { text: merged, fileName: cleanName };
  } catch (err) {
    if (err instanceof ResumeParseError) throw err;
    throw new ResumeParseError(
      `Failed extracting text from PDF pages: ${err instanceof Error ? err.message : 'parse error'}`,
    );
  } finally {
    await doc.destroy().catch(() => undefined);
  }
}
