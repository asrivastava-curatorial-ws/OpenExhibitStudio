declare module '@micropython/micropython-webassembly-pyscript/micropython.mjs' {
  export function loadMicroPython(options?: {
    url?: string;
    heapsize?: number;
    pystack?: number;
    linebuffer?: boolean;
    stdin?: () => number | null;
    stdout?: (line: string) => void;
    stderr?: (line: string) => void;
  }): Promise<{
    FS: { mkdirTree(p: string): void; writeFile(p: string, d: string): void };
    registerJsModule(name: string, mod: object): void;
    runPython(code: string): unknown;
    runPythonAsync(code: string): Promise<unknown>;
  }>;
}
