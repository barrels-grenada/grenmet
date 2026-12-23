// The API cuts the rendered body at 1,000. "From {first} {last}: " uses
// two names of up to 100 characters each, plus eight fixed characters.
export const MESSAGE_LIMIT = 1000 - 208;
