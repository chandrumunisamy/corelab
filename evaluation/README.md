# Replacement grant evaluation

For one rejected booking charge, choose a single eligible replacement grant or abstain. This is a policy decision. The criteria cover ownership, facility access, balance, expiry, and a unique highest remaining balance.

| Approach | Verified moves (6 cases) | Correct abstentions (6 cases) | Wrong or rejected (all 12) | Provider errors (all 12) | p50 / p95 (all 12) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Deterministic rules | 6 | 6 | 0 | 0 | 0.015 / 0.053 ms |
| Qwen2.5-1.5B-Instruct Q4_K_M | 0 | 6 | 6 | 0 | 1,645 / 2,437 ms |

Each approach received the same case data and was allowed one proposal or abstention per case. The grader compared the declared action and grant ID to a hand-labeled result. An abstention when an eligible grant should be selected counts as wrong. Case contents, exact responses, timings and runtime metadata are in [funding-results.json](funding-results.json).

The local model ran through llama.cpp on a Windows Intel i5-13420H CPU with six threads. The runtime passed a separate positive control for returning an explicit move in the expected JSON format. The scored run returned valid abstentions for all 12 cases, including all six that required a move. Model timings include the local HTTP call and generation. Rules timings are for an in-process function call. The reported p50 and p95 use the nearest rank over 12 attempts.

CoreLab uses the rules for the live sandbox. The results support that choice for this policy and test set. Twelve synthetic cases and one small model leave performance on other models, inputs, and policies open. This experiment grades recommendations. The booking sandbox separately verifies real writes and their effects.

## Reproduce

Install [llama.cpp](https://github.com/ggml-org/llama.cpp) and download [Qwen2.5-1.5B-Instruct Q4_K_M](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/tree/91cad51170dc346986eccefdc2dd33a9da36ead9). The runtime revision and file checksum are recorded in the results. From the repository root, with Node 24:

~~~sh
llama-server -m qwen2.5-1.5b-instruct-q4_k_m.gguf --alias qwen2.5-1.5b-instruct-q4_k_m --host 127.0.0.1 --port 3091 -t 6 -c 1536 -np 1 -ngl 0
~~~

In another terminal:

~~~sh
node evaluation/run-funding.ts http://127.0.0.1:3091/v1 qwen2.5-1.5b-instruct-q4_k_m funding-reproduction.json
~~~
