/** build.mjs loads stylesheets as text; the page renders them in a <style> element. */
declare module '*.css' {
  const text: string
  export default text
}
