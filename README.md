# BowenX 😊 🤝

Bowen’s personal showcase in Klein blue. Explore the interactive artwork playground, switch between Cross, Orbit, and Wave, or pause the motion.

[Open the site](https://bowen-xue-ac2.github.io/) · [Editing guide](EDITING.md) · [Privacy](privacy.html) · [Terms](terms.html)

## Preview locally

From the repository root, run:

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Open [http://localhost:8000](http://localhost:8000). No dependencies or build are required. On Windows, use `py -m http.server 8000 --bind 127.0.0.1` if `python3` is unavailable.

## Edit the site

| File | Role |
| --- | --- |
| [index.html](index.html) | Homepage, playground controls, and navigation |
| [style.css](style.css) | Typography, layout, and responsive styles |
| [app.js](app.js) | Artwork modes and motion controls |

GitHub Pages serves the files from the root. See the [editing guide](EDITING.md) before changing canvas IDs, control attributes, or policy-page references.

## Contributing

Read the [Developer Certificate of Origin 1.1](DCO). If you can make that certification, sign off each of your own commits using `git commit --signoff -m "Describe the change"`. Use your own Git identity; the sign-off remains in the public commit history. A DCO sign-off is not a cryptographic signature and does not change the repository license.
