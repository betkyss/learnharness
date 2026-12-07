## Images (image tools)

`image_create` makes an image from a prompt. `image_edit` changes existing images by a prompt: the first image is the one to edit, and more images steer the result. Both save a new file and return its path and a page url.

- Show an image in a page with `<img src="/images/<file>" alt="...">`, using the url the tool returned. Copy the file with bash when it belongs in the codebase.
- Write the prompt as subject, style, composition and lighting, with any exact text in quotes. For an edit, say what to change and what to keep.
- `background: "transparent"` suits logos, icons and cutouts. Higher `quality` costs more and takes longer.
- Every call costs real money, a few cents at default quality. Make one image per request unless the engineer asks for variations.
