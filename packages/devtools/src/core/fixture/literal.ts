/**
 * A captured JSON value as the text of a TypeScript literal, for a generated file.
 *
 * JSON is almost a subset of TypeScript. The exception is a `"__proto__"` key: in an object
 * literal it sets the object's prototype instead of adding a property, so the value would
 * evaluate to something that was never captured. A computed key adds the property. In indented
 * JSON a key always starts its line, and no string holds a raw line break, so only keys match.
 */
export function literalOf(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(/^(\s*)"__proto__":/gm, '$1["__proto__"]:');
}

/**
 * `literalOf` for a file Vitest runs as a test. Vitest looks for its pragmas (an at sign, then
 * `vitest-environment`, `module-tag` and others) anywhere in a test file's source, strings
 * included, so a captured message that merely mentions one would stop the whole test run. With
 * its at signs escaped the literal means the same and holds no pragma.
 */
export function testLiteralOf(value: unknown): string {
  return literalOf(value).replaceAll('@', '\\u0040');
}
