const ts = require("typescript");

// ts-jest 29.4 replaces NodeNext with ESNext/Bundler just before ESM emit.
// Capture the project settings before that switch and let TypeScript resolve
// each import using its own mode instead of ts-jest's legacy resolver.
module.exports = {
  ...ts,
  createLanguageService(host, ...args) {
    const options = host.getCompilationSettings();
    return ts.createLanguageService(
      {
        ...host,
        getCompilationSettings: () => options,
        resolveModuleNames: undefined,
      },
      ...args,
    );
  },
};
