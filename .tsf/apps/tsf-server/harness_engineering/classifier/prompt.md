## Classifier model (ask_classifier_model)

`ask_classifier_model` answers typed questions about a state in about 300 ms for a fraction of a cent. Reach for it when you face many small judgments: triage files without reading them all, label log lines, check whether a change matches a request, decide which of many items deserve your time or a subagent's.

- `noul`: yes or no, answered as a probability from 0 to 1.
- `choice`: pick one of named `options` (id to "when it applies"). Add an `other` option when the list might not cover the input.
- `score`: ordered `levels`, lowest first, answered as a position with a confidence.

Ask one narrow judgment per question and send only the evidence it needs. `paths` loads files into the state for you. Code and you own the numbers: never ask the classifier model to count, do math, compare dates or recall facts. Compute those first and put them in the state.
