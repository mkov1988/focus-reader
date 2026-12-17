#!/usr/bin/env python3
"""Listen-test samples for candidate narration voices.

Reads the short passages in ./passages with one open voice model and writes
one WAV per passage. Run by .github/workflows/voice-samples.yml on a GitHub
runner (CPU). This is listen-test material only: nothing here is shipped
audio, and none of it touches the narration pipeline in the parent folder.

Engines:
  tontaube  TontaubeV1.1 through its local server (preset voice, audiobook style)
  flash     TontaubeV1.1 Flash through its local server (one built-in voice)
  qwen      Qwen3-TTS 1.7B CustomVoice in-process (built-in speaker)
  kokoro    today's personas (marlowe, rowan, hazel) with the shipping recipe
            from ../synth.py and ../voices.json, as the baseline to compare against
"""
import argparse
import base64
import io
import os
import pathlib
import re
import time

import numpy as np
import soundfile as sf

HERE = pathlib.Path(__file__).resolve().parent
SERVER = "http://127.0.0.1:8080"


def load_passages(which):
    files = sorted((HERE / "passages").glob("*.txt"))
    if which != "all":
        files = [f for f in files if f.stem == which]
    if not files:
        raise SystemExit(f"no passage named {which!r}")
    return [(f.stem, f.read_text(encoding="utf-8").strip()) for f in files]


def split_chunks(paragraph, limit=320):
    """Pack whole sentences into chunks of at most `limit` characters."""
    sentences = re.findall(r".+?[.!?][\"”’)\]]*(?:\s+|$)|.+$", paragraph)
    chunks, current = [], ""
    for sentence in sentences:
        if current and len(current) + len(sentence) > limit:
            chunks.append(current.strip())
            current = sentence
        else:
            current += sentence
    if current.strip():
        chunks.append(current.strip())
    return chunks


def tontaube_predict(text, voice, flash):
    import requests

    body = {"text": text, "language": "english", "format": "wav"}
    if not flash:
        body["tag"] = "audiobook"
        body["voice_path"] = f"samples/{voice}.mp3"
    response = requests.post(f"{SERVER}/predict", json=body, timeout=None)
    if response.status_code != 200:
        raise SystemExit(f"/predict {response.status_code}: {response.text[:600]}")
    audio, rate = sf.read(io.BytesIO(base64.b64decode(response.json()["audio_b64"])), dtype="float32")
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    return audio, rate


def qwen_reader(voice):
    import torch
    from qwen_tts import Qwen3TTSModel

    torch.set_num_threads(os.cpu_count() or 4)
    model = Qwen3TTSModel.from_pretrained(
        "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice", device_map="cpu", dtype=torch.float32
    )

    def read(text):
        parts, rate = [], 24000
        paragraphs = [p for p in text.split("\n\n") if p.strip()]
        for paragraph in paragraphs:
            for chunk in split_chunks(paragraph):
                started = time.time()
                wavs, rate = model.generate_custom_voice(text=chunk, language="English", speaker=voice)
                wav = np.asarray(wavs[0], dtype="float32").reshape(-1)
                parts.append(wav)
                parts.append(np.zeros(int(rate * 0.2), dtype="float32"))
                print(f"    chunk {len(chunk)} chars -> {len(wav) / rate:.1f}s audio in {time.time() - started:.0f}s", flush=True)
            parts.append(np.zeros(int(rate * 0.35), dtype="float32"))
        return np.concatenate(parts), rate

    return read


def kokoro_reader(persona):
    import sys

    sys.path.insert(0, str(HERE.parent))
    import synth  # the shipping pipeline's own voice recipe

    cfg = synth.VOICES["personas"][persona]
    spec = cfg["kokoro"]
    pipeline = synth.make_pipeline(spec, None)
    voice = synth.load_blend(pipeline, spec)
    speed = synth.persona_speed(cfg, synth.VOICES["speed"])

    def read(text):
        parts = []
        for paragraph in [p for p in text.split("\n\n") if p.strip()]:
            audio, _ = synth.synth_unit(pipeline, voice, paragraph, speed)
            parts.append(audio)
            parts.append(np.zeros(int(synth.SAMPLE_RATE * 0.35), dtype="float32"))
        return np.concatenate(parts), synth.SAMPLE_RATE

    return read, lambda path: synth.apply_pitch(path, cfg.get("pitchSemitones"))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", required=True, choices=["tontaube", "flash", "qwen", "kokoro"])
    parser.add_argument("--voice", required=True)
    parser.add_argument("--passage", default="all")
    parser.add_argument("--out", default="out")
    args = parser.parse_args()

    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    post = None
    if args.engine == "qwen":
        read = qwen_reader(args.voice)
    elif args.engine == "kokoro":
        read, post = kokoro_reader(args.voice)
    else:
        read = lambda text: tontaube_predict(text, args.voice, flash=args.engine == "flash")

    for name, text in load_passages(args.passage):
        started = time.time()
        print(f"{name}: {len(text.split())} words with {args.engine}/{args.voice}", flush=True)
        audio, rate = read(text)
        seconds, elapsed = len(audio) / rate, time.time() - started
        target = out / f"{name}--{args.engine}-{args.voice.lower()}.wav"
        sf.write(target, audio, rate, subtype="PCM_16")
        if post:
            post(target)
        words_per_minute = len(text.split()) / (seconds / 60)
        print(
            f"  wrote {target.name}: {seconds:.0f}s audio in {elapsed:.0f}s "
            f"({seconds / elapsed:.2f}x real time, {words_per_minute:.0f} WPM)",
            flush=True,
        )


if __name__ == "__main__":
    main()
