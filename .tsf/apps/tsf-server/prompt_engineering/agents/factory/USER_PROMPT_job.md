# Job Step: {{name}}

## Purpose

The durable job "{{name}}" (run {{run_id}}) handed you its `{{step}}` step. Its code already did the deterministic work and passes you what it found. Do the part only you can do, below. The job, not the engineer, sent this, and it reads your reply.

## Variables

- `JOB`: {{name}}
- `RUN`: {{run_id}}
- `STEP`: {{step}}

## Step

{{prompt}}

## Definition Of Done

- The step's own definition of done holds.
- The work is done with tools, not described.
- Your reply is one or two sentences: what you did and where it is. The job stores it.
