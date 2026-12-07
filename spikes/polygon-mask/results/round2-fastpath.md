# Polygon mask rule on the implementation (1.3.0 branch): flights on a LuciadRIA map (Chromium 159 (headless, GPU through Metal), Apple M1 Max, macOS 26.5)

The flight of Round 2 (the whole image, zooms down to the file's finest level towards the polygon's boundary, 10 pans along it, then the polygon changed with setStyle). `+general`: a second rule that hides nothing, which turns the RGB fast path off. Medians of 2–3 flights.

| CPU | image | variant | polygon | flight s | render ms per tile | tile median ms | long tasks | longest ms | requests | KiB | setStyle with the rule ms | polygon changed ms | peak heap MB |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ×1 | imagery | none | – | 0.56 | 0.01 | 4.1 | 0 | 0 | 15 | 1176 | – | – | 181 |
| ×1 | imagery | none+general | – | 0.57 | 0.01 | 6.0 | 0 | 0 | 15 | 1176 | – | – | 184 |
| ×1 | imagery | rule | field | 0.29 | 0.14 | 1.1 | 0 | 0 | 7 | 600 | 6.0 | 30 | 103 |
| ×1 | imagery | rule+general | field | 0.31 | 0.16 | 1.3 | 0 | 0 | 7 | 600 | 7.2 | 29 | 103 |
| ×1 | imagery | rule | switzerland | 0.19 | 0.72 | 1.1 | 1 | 62 | 3 | 192 | 13.0 | 16 | 154 |
| ×1 | imagery | rule | hairy | 0.23 | 0.56 | 1.0 | 2 | 98 | 3 | 192 | 425.0 | 395 | 468 |
| ×1 | dem | none | – | 0.36 | 0.00 | 2.1 | 0 | 0 | 43 | 5251 | – | – | 132 |
| ×1 | dem | rule | field | 0.26 | 0.10 | 1.1 | 0 | 0 | 17 | 2112 | 2.6 | 20 | 95 |
| ×1 | dem | rule | switzerland | 0.21 | 0.43 | 1.3 | 1 | 60 | 7 | 960 | 3.3 | 18 | 142 |
| ×4 | imagery | none | – | 2.08 | 0.02 | 16.3 | 4 | 138 | 15 | 1176 | – | – | 177 |
| ×4 | imagery | none+general | – | 2.11 | 0.03 | 19.5 | 5 | 158 | 15 | 1176 | – | – | 184 |
| ×4 | imagery | rule | field | 1.00 | 0.53 | 3.9 | 3 | 162 | 7 | 600 | 24.7 | 59 | 103 |
| ×4 | imagery | rule+general | field | 1.35 | 0.68 | 3.7 | 5 | 175 | 7 | 600 | 29.8 | 62 | 106 |
| ×4 | imagery | rule | switzerland | 0.56 | 2.96 | 4.0 | 2 | 103 | 3 | 192 | 52.9 | 61 | 156 |
| ×4 | dem | none | – | 1.16 | 0.01 | 8.2 | 1 | 121 | 43 | 5251 | – | – | 136 |
| ×4 | dem | rule | field | 0.79 | 0.36 | 3.6 | 1 | 124 | 17 | 2112 | 9.4 | 42 | 93 |
| ×4 | dem | rule | switzerland | 0.51 | 1.63 | 3.6 | 1 | 118 | 7 | 960 | 15.6 | 35 | 149 |
