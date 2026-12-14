const SHORT_ID_HEAD = 6;
const SHORT_ID_TAIL = 6;
const SHORT_ID_ELLIPSIS = "...";

export function shortenId(id: string): string {
  return id.length > SHORT_ID_HEAD + SHORT_ID_TAIL + SHORT_ID_ELLIPSIS.length
    ? `${id.slice(0, SHORT_ID_HEAD)}${SHORT_ID_ELLIPSIS}${id.slice(-SHORT_ID_TAIL)}`
    : id;
}
