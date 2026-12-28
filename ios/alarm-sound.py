"""Generate the short non-musical fallback alert bundled with Ringside."""
import math
import struct
import wave
from pathlib import Path

rate = 22050
# Three groups of pulses with a gradual attack. The iPhone's system alarm
# remains in charge of the repeating sound and stop button.
with wave.open(str(Path(__file__).parent / "Ringside" / "RingPulse.wav"), "wb") as output:
    output.setparams((1, 2, rate, 0, "NONE", "not compressed"))
    samples = bytearray()
    for frame in range(8 * rate):
        t = frame / rate
        group_time = t % 3.2
        pulse = group_time % 0.285
        level = min(1.0, pulse / 0.016, max(0, (0.198 - pulse) / 0.05)) if group_time < 1.425 else 0
        phase = math.tau * (825 * pulse + 280 * pulse**2)
        tone = 0.7 * math.sin(phase) + 0.2 * math.sin(2 * phase) + 0.1 * math.sin(3 * phase)
        samples.extend(struct.pack("<h", int(30000 * level * min(1.0, 0.46 + 0.17 * t) * tone)))
    output.writeframes(samples)
