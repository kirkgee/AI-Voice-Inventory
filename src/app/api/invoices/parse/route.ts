import { NextRequest, NextResponse } from 'next/server';
import {
  normalizeParsedInvoiceData,
  parseInvoiceTextHeuristic,
} from '@/lib/invoices/invoiceParser';
import { InvoiceParseApiResponse } from '@/types/invoiceIngestion';

export const runtime = 'nodejs';
export const maxDuration = 30;

const EXTRACTION_PROMPT = `You are an expert supply-chain and accounts-payable invoice parser for an inventory management system.
Analyze the provided invoice, packing slip, or receipt and return ONLY valid JSON matching this exact schema (no markdown, no commentary):
{
  "supplier": {
    "name": "string (vendor/supplier company name)",
    "email": "string or null",
    "phone": "string or null",
    "address": "string or null",
    "website": "string or null",
    "taxId": "string or null"
  },
  "invoiceNumber": "string",
  "invoiceDate": "YYYY-MM-DD",
  "dueDate": "YYYY-MM-DD or null",
  "currency": "USD",
  "subtotal": 0,
  "tax": 0,
  "total": 0,
  "confidence": "high | medium | low",
  "notes": "string or null",
  "items": [
    {
      "sku": "string (manufacturer part number, item code, or empty string if absent)",
      "description": "string (clear item, material, or service description)",
      "itemCategory": "part | material | service",
      "quantity": 1,
      "unitPrice": 0,
      "lineTotal": 0,
      "unitOfMeasure": "ea | ft | box | hr | null",
      "lotNumber": "string or null"
    }
  ]
}
Rules:
- Classify physical discrete components/hardware as "part", raw/bulk/consumable supplies as "material", and labor/shipping/fees/repairs/calibration as "service".
- Extract EVERY line item on the invoice.
- Return numeric values for quantity, unitPrice, lineTotal, subtotal, tax, and total (no currency symbols).
- If unitPrice is missing but lineTotal and quantity are present, compute unitPrice = lineTotal / quantity.`;

function extractJsonObject(rawText: string): any {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('AI response did not contain valid JSON.');
  }
}

async function parseWithGemini(
  apiKey: string,
  imageBase64?: string,
  mimeType?: string,
  rawText?: string
): Promise<any> {
  const parts: any[] = [{ text: EXTRACTION_PROMPT }];

  if (imageBase64 && mimeType) {
    parts.push({
      inlineData: {
        mimeType,
        data: imageBase64,
      },
    });
  }
  if (rawText?.trim()) {
    parts.push({
      text: `Additional invoice text:\n${rawText.trim()}`,
    });
  }

  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastError: Error | null = null;

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      lastError = new Error(`Gemini (${model}) returned ${res.status}: ${errBody.slice(0, 200)}`);
      continue;
    }

    const json = await res.json();
    const candidateText =
      json?.candidates?.[0]?.content?.parts
        ?.map((p: any) => p.text || '')
        .join('') || '';

    if (candidateText.trim()) {
      return extractJsonObject(candidateText);
    }
    lastError = new Error(`Gemini (${model}) returned empty content.`);
  }

  throw lastError || new Error('Gemini invoice extraction failed.');
}

async function parseWithOpenAI(
  apiKey: string,
  imageBase64?: string,
  mimeType?: string,
  rawText?: string
): Promise<any> {
  const content: any[] = [{ type: 'text', text: EXTRACTION_PROMPT }];

  if (imageBase64 && mimeType && mimeType.startsWith('image/')) {
    content.push({
      type: 'image_url',
      image_url: {
        url: `data:${mimeType};base64,${imageBase64}`,
      },
    });
  }
  if (rawText?.trim()) {
    content.push({
      type: 'text',
      text: `Invoice text:\n${rawText.trim()}`,
    });
  }

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content }],
    }),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`OpenAI returned ${res.status}: ${errBody.slice(0, 200)}`);
  }

  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content || '';
  return extractJsonObject(text);
}

export async function POST(req: NextRequest): Promise<NextResponse<InvoiceParseApiResponse>> {
  try {
    const body = await req.json();
    const rawDataUrl: string = typeof body?.imageDataUrl === 'string' ? body.imageDataUrl : '';
    let imageBase64: string | undefined =
      typeof body?.imageBase64 === 'string' ? body.imageBase64 : undefined;
    let mimeType: string | undefined =
      typeof body?.mimeType === 'string' ? body.mimeType : undefined;
    const rawText: string = typeof body?.rawText === 'string' ? body.rawText : '';

    if (rawDataUrl && !imageBase64) {
      const match = rawDataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        mimeType = mimeType || match[1];
        imageBase64 = match[2];
      }
    }

    if (!imageBase64 && !rawText.trim()) {
      return NextResponse.json(
        {
          success: false,
          provider: 'manual',
          error: 'Please provide an invoice photo/file or paste invoice text to parse.',
        },
        { status: 400 }
      );
    }

    // Guard against huge payloads (~12MB base64 limit)
    if (imageBase64 && imageBase64.length > 16_000_000) {
      return NextResponse.json(
        {
          success: false,
          provider: 'manual',
          error: 'Invoice file is too large. Please upload an image or PDF under 10 MB.',
        },
        { status: 413 }
      );
    }

    const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY;
    const openAiKey = process.env.OPENAI_API_KEY;

    if (geminiKey) {
      try {
        const parsed = await parseWithGemini(geminiKey, imageBase64, mimeType, rawText);
        return NextResponse.json({
          success: true,
          provider: 'gemini',
          data: normalizeParsedInvoiceData(parsed),
        });
      } catch (err: any) {
        console.error('Gemini invoice parse error:', err);
        if (rawText.trim()) {
          return NextResponse.json({
            success: true,
            provider: 'heuristic',
            data: parseInvoiceTextHeuristic(rawText),
            warning: `AI Vision request failed (${err?.message || 'error'}). Parsed pasted text instead — please verify fields.`,
          });
        }
        return NextResponse.json({
          success: true,
          provider: 'manual',
          data: normalizeParsedInvoiceData({}),
          warning:
            'AI Vision could not read this image right now. Your invoice photo is attached — please enter or verify the supplier and line items below.',
        });
      }
    }

    if (openAiKey && (!mimeType || mimeType.startsWith('image/'))) {
      try {
        const parsed = await parseWithOpenAI(openAiKey, imageBase64, mimeType, rawText);
        return NextResponse.json({
          success: true,
          provider: 'openai',
          data: normalizeParsedInvoiceData(parsed),
        });
      } catch (err: any) {
        console.error('OpenAI invoice parse error:', err);
      }
    }

    if (rawText.trim()) {
      return NextResponse.json({
        success: true,
        provider: 'heuristic',
        data: parseInvoiceTextHeuristic(rawText),
        warning:
          'Parsed using built-in text extraction (configure GEMINI_API_KEY on the server for direct photo OCR). Please verify the extracted fields below.',
      });
    }

    return NextResponse.json({
      success: true,
      provider: 'manual',
      data: normalizeParsedInvoiceData({}),
      warning:
        'Invoice photo attached! Automatic photo OCR requires GEMINI_API_KEY on the server — you can paste invoice text to auto-extract or complete the supplier and line items below.',
    });
  } catch (err: any) {
    console.error('Invoice parse route error:', err);
    return NextResponse.json(
      {
        success: false,
        provider: 'manual',
        error: err?.message || 'Failed to parse invoice.',
      },
      { status: 500 }
    );
  }
}
