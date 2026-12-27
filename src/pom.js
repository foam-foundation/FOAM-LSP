foam.POM({
  name: 'lsp',
  files: [
    { name: 'FileModelCache', flags: 'js' },
    { name: 'CursorSentinel', flags: 'js' },
    { name: 'CompletionItem', flags: 'js' },
    { name: 'Diagnostic', flags: 'js' },
    { name: 'FoamIndex', flags: 'js' },
    { name: 'FoamClassGrammar', flags: 'js' },
    { name: 'World', flags: 'js' },
    { name: 'Binder', flags: 'js' },
    { name: 'JavaBinder', flags: 'js' },
    { name: 'NameResolver', flags: 'js' },
    { name: 'References', flags: 'js' },
    { name: 'JrlGrammar',       flags: 'js' },
    { name: 'CursorAnalyzer', flags: 'js' },
    { name: 'FileClassifier', flags: 'js' },
    { name: 'CSSTokenResolver', flags: 'js' },
    { name: 'JrlLoader', flags: 'js' },
    { name: 'I18nProviders', flags: 'js' },
    { name: 'JournalEntryIndex', flags: 'js' },
    { name: 'JavaGrammar', flags: 'js' },
    { name: 'JavaParser', flags: 'js' },
    { name: 'AxiomCatalog', flags: 'js' },
    { name: 'ModelCompletion', flags: 'js' }
  ],
  projects: [
    { name: 'handlers/pom' },
    { name: 'test/pom', flags: 'test' }
  ]
});
