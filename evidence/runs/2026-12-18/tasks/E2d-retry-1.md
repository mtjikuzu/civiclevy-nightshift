Verification of E2d (Verify replacement identity documents) failed. Fix these failures in the existing worktree, then stop:

- go test: === RUN TestEmbeddedDocumentsPresent === PAUSE TestEmbeddedDocumentsPresent === RUN TestOpenAPIDocumentValidates === PAUSE TestOpenAPIDocumentValidates === RUN TestGuideWalkthroughIsSelfSufficient === PAUSE TestGuideWalkthroughIsSelfSufficient === RUN TestDocumentMatchesRunningService === PAUSE TestDocumentMatchesRunningService === CONT TestOpenAPIDocumentValidates === CONT TestGuideWalkthroughIsSelfSufficient === CONT TestDocumentMatchesRunningService === CONT TestEmbeddedDocumentsPresent --- PASS: TestEmbeddedDocumentsPresent (0.01s) --- PASS: TestOpenAPIDocumentValidates (0.18s)

Re-run the same checks locally and finish with a short summary. Do not start other work.
