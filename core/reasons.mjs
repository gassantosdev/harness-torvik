// Why an attempt was rejected, in short, from the files the loop writes.

/** The reviewer numbers each problem in a bold title: "**1. ...**". */
export function reviewReasons(text) {
  const titles = [...text.matchAll(/^\*\*\s*\d+\.\s*(.+?)\*\*\s*$/gm)].map(([, title]) => title);
  if (titles.length > 0) return titles;
  const first = text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line && line !== 'REPROVADO');
  return [first ?? 'sem motivo informado'];
}

/** The commands that failed, from the report of the checks. */
export const failedCommands = (report) => [...report.matchAll(/^### Falhou: (.+)$/gm)].map(([, command]) => command);
