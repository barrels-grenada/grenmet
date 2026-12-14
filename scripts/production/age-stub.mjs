// A stand-in for the age binary so the encryption tests run on any machine (CI
// images do not ship age). Same command line as the parts of age the backups use:
// encrypt (-R file | -r key) -o out in, decrypt -d -i identity -o out in, --version.
// The "ciphertext" is the real age header followed by the input, which is enough to
// test the fail-closed and header logic; real encryption is age's own job.
export const AGE_STUB = `#!/bin/bash
[[ "$1" == --version ]] && exit 0
mode=enc
while getopts "dR:r:i:o:" opt; do
  case $opt in
    d) mode=dec;; R) recipients=$OPTARG;; r) recipient=$OPTARG;; i) identity=$OPTARG;; o) out=$OPTARG;;
  esac
done
shift $((OPTIND-1))
if [[ $mode == dec ]]; then
  [[ -s "$identity" ]] || exit 1
  [[ "$(head -n 1 "$1")" == "age-encryption.org/v1" ]] || exit 1
  tail -n +3 "$1" > "$out"
else
  if [[ -n "\${recipients:-}" ]]; then grep -q "^age1" "$recipients" || exit 1; else [[ -n "\${recipient:-}" ]] || exit 1; fi
  printf "age-encryption.org/v1\\\\n-> X25519 stub\\\\n" > "$out"
  if [[ -n "\${1:-}" ]]; then cat "$1" >> "$out"; elif [[ -p /dev/stdin ]]; then cat >> "$out"; else exit 1; fi
fi
`;
