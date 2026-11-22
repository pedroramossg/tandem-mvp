import type { ParseStreamEvent } from "@/lib/ai/gemini-parser";

export const SAMPLE_DIET_TEXT = `*Café da Manhã (1 por dia)*

*Pão com ovo*
• 1 pão francês ou 2 fatias de pão de forma
• 2 ovos mexidos
• 1 fatia média de queijo mussarela ou minas
• 1 xícara de café com leite
• 1 maçã

*Rap10 com carne*
• 1 disco de Rap10 integral
• 3 colheres de sopa bem cheias de patinho moído ou carne desfiada
• 1 fatia média de queijo mussarela ou minas
• 1 colher de sopa de requeijão light ou creme de ricota
• 1 xícara de café preto ou com leite

*Crepioca doce*
• 2 ovos inteiros
• 2 colheres de sopa de goma de tapioca
• 2 fatias médias de queijo minas frescal
• 1 colher de sopa rasa de geleia ou doce de leite por cima

*Lanche da Manhã*

*Opção 1*
• 1 pote de iogurte grego zero
• 1 porção de uvas sem semente ou morangos

*Opção 2*
• 1 yopro ou leite fermentado (200 ml)
• 1 maçã
• 4 castanhas de caju

*Opção 3*
• 1 paradinha de proteína do Pedro (Hydroprotein)

*Almoço*

*Em casa*
• 1 filé grande de peito de frango grelhado (tamanho da mão mais ou menos)
• 4 colheres de sopa de arroz
• 1 concha média de feijão
• Salada à vontade com um pouco de azeite
• Sobremesa: 2 quadradinhos de chocolate ao leite ou meio amargo se quiser

*RU*
• Proteína: Pegar a porção completa servida (se tiver ovo cozido ou opção extra de proteína no dia, pode pegar)
• Arroz: 3 colheres de servir rasas (como a colher do RU é grande, cuidar para não fazer montanha né bb)
• Feijão: 1 concha média
• Salada e legumes: Encher metade do prato antes de colocar o arroz e o feijão. Evita muito molho na salada e farofa tbm.

*Lanche da Tarde (Pré ou pós treino)*

*Opção 1 (Sanduíche doce)*
• 2 fatias de pão de forma
• 2 fatias médias de queijo minas frescal
• 1 colher de sopa rasa de doce de leite cremoso ou goiabada

*Opção 2 (Wrap salgado)*
• 1 disco dbbRap10 integral (ou 2 fatias de pão de forma)
• 3 colheres de sopa bem cheias de frango desfiado
• 1 colher de sopa de requeijão light ou creme de ricota

*Cookie*
• 1 cookie (garantido pelo menos 1x na semana, podendo repetir até 2x)
• 1 copo (200 ml) de leite gelado ou café com leite

*Jantar*

*Opção 1 (Macarrão molho de tomate)*
• 1 pegador cheio (ou 4 colheres de sopa cheias) de macarrão cozido
• 4 a 5 colheres de sopa bem cheias de patinho moído ou frango desfiado
• Molho de tomate natural à vontade OU 2 a 3 colheres de sopa de molho branco (pode por queijo ralado se quiser)
• Salada ou legumes acompanhando

*Opção 2 (Purê ou batata)*
• 4 a 5 colheres de sopa cheias de patinho moído (ou 1 filé de frango)
• 3 colheres de sopa de purê de batata ou batata assada
• Legumes refogados ou normais

*Opção 3 (Rápida)*
• 1 ou 2 discos de Rap10 integral
• 4 colheres de sopa de patinho moído ou frango desfiado
• 1 fatia de queijo
• Alface e tomate a gosto

*Ta liberado*

• Churrasco no final de semana
• Hamburguer mais saudavel substituindo uma refeição por exemplo
• Uma refeição 100% livre por semana
• *Água:* Meta de 2 litros por dia.`;

export const SAMPLE_WORKOUT_TEXT = `Treino Força Casal
Segunda: Peito e Costas
• Supino Inclinado c/ Halteres 3x 6-10 (90s)
• Puxada Frontal 3x 8-12 (90s)
• Remada Baixa 3x 10-12
Quarta: 1 exercício de ombro, 1 de bíceps, 1 de tríceps
Sexta: Pernas
• Agachamento Livre 4x 8-10 (120s)
• Leg Press 45 3x 10-12
• 1 exercício de panturrilha
Sábado: repetir treino de Segunda`;

export const WEEKDAY_NAMES_PT = [
  "Dom",
  "Seg",
  "Ter",
  "Qua",
  "Qui",
  "Sex",
  "Sáb",
] as const;

export async function consumeParseSseStream<T>(params: {
  url: string;
  rawText: string;
  signal?: AbortSignal;
  onChunk: (chunkText: string) => void;
  onParsed: (data: T, source: "gemini" | "deterministic") => void;
  onDone: (source: "gemini" | "deterministic") => void;
}): Promise<void> {
  const response = await fetch(params.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ rawText: params.rawText }),
    signal: params.signal,
  });

  if (!response.ok) {
    const errBody = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(
      errBody.error || `Falha ao analisar texto (HTTP ${response.status})`
    );
  }

  if (!response.body) {
    throw new Error("Stream indisponível na resposta do servidor.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processBlock = (block: string) => {
    const trimmed = block.trim();
    if (!trimmed) return;

    let eventType = "message";
    const dataLines: string[] = [];

    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith("event:")) {
        eventType = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trim());
      }
    }

    if (dataLines.length === 0) return;

    let payload: ParseStreamEvent<T>;
    try {
      payload = JSON.parse(dataLines.join("\n")) as ParseStreamEvent<T>;
    } catch {
      return;
    }

    const kind = payload.type ?? eventType;
    if (kind === "chunk" && "text" in payload) {
      params.onChunk(payload.text);
    } else if (kind === "parsed" && "data" in payload) {
      params.onParsed(payload.data, payload.source);
    } else if (kind === "done" && "source" in payload) {
      params.onDone(payload.source);
    } else if (kind === "error" && "message" in payload) {
      throw new Error(payload.message);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: !done });
    } else if (done) {
      buffer += decoder.decode();
    }

    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      processBlock(block);
      boundary = buffer.indexOf("\n\n");
    }

    if (done) {
      if (buffer.trim()) {
        processBlock(buffer);
      }
      break;
    }
  }
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding)
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

export async function waitForServiceWorkerReady(
  timeoutMs = 3000
): Promise<ServiceWorkerRegistration> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    throw new Error("Service Worker indisponível neste navegador.");
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              "Service Worker não respondeu a tempo. Use HTTPS ou localhost para ativar notificações."
            )
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
