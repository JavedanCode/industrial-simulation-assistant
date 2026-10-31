# Midterm progress report

LaTeX source for the midterm progress report of the Industrial Simulation
Assistant, built on the Istanbul Arel University report template.

## Files

| File | Purpose |
| ---- | ------- |
| `thesis.tex` | Main document: preamble, title metadata, front matter, bibliography |
| `sections/01_introduction.tex` | Motivation, problem statement, objectives, contributions, scope |
| `sections/02_background.tex` | Discrete-event simulation, grounding, prompt injection, local-first work |
| `sections/03_method.tex` | Architecture, pipeline, insights, API, AI boundary, mobile, testing, deployment |
| `sections/04_results.tex` | Example analysis, verification, deployment, ongoing scope-control investigation |
| `sections/05_conclusion.tex` | Summary, contributions, limitations, future work |
| `references.bib` | IEEE bibliography |
| `arel_thesis.sty` | University style file, patched so the Turkish abstract heading reads `Özet` |
| `logo.png` | Title-page logo |
| `thesis_template_reference.tex` | Untouched copy of the original template body, kept for comparison |
| `thesis.pdf` | Compiled report |

## Build

The document uses `fontspec` so that Turkish characters (`ı`, `ş`, `ğ`, `İ`)
render correctly. It must be compiled with **XeLaTeX** or **LuaLaTeX**;
pdfLaTeX will fail on the font setup.

Local build with Tectonic (what produced `thesis.pdf`):

```powershell
tectonic -X compile thesis.tex --keep-logs
```

Overleaf: upload the folder, then set *Menu → Compiler* to **XeLaTeX**.

A classic TeX Live / MiKTeX build is the same, with BibTeX run in between:

```bash
xelatex thesis
bibtex thesis
xelatex thesis
xelatex thesis
```

## Before submission

The title page still contains placeholders. Replace them in `thesis.tex`:

```latex
\gradyear{June 2027}
\studentname{Student Name and Surname}
\studentid{Student ID}
\supervisor{Supervisor Full Name}
```

Also confirm the project title and the Turkish title (`\title`, `\trtitle`)
with the supervisor, and check the course page limit. The current build is
50 pages including front matter and bibliography.

## Content rules used

- Every factual claim about the implementation is taken from the repository
  (tests, source, README, `docs/`).
- The off-topic / prompt-injection issue is presented as an ongoing
  investigation with candidate defences and planned metrics, not as a finished
  feature.
- No app screenshots are included yet; the report uses architecture and
  pipeline diagrams plus result tables instead.
