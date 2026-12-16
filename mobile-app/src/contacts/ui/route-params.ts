/** The first value of a route parameter, which expo-router gives as one text or a list; '' when it is absent. */
export function firstParam(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? '';
}
