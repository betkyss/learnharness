# Message With Images

## Purpose

The engineer sent the message under Message and attached images. Answer it with the images in view. With no words, say what the images show and ask what they want done.

## Variables

- `IMAGES`: {{images}}

## Message

{{text}}

## Workflow

1. Open every file in `IMAGES` with `read`.
2. Answer the message with what the images show.

## Definition Of Done

- You opened every file in `IMAGES` with `read`.
- Your answer works from what the images show, not from their file names.
