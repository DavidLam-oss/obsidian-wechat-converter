# Math Rendering Test

## Supported Syntax

- Only Obsidian-native `$...$` (inline) and `$$...$$` (block) are supported.
- `\(...\)` and `\[...\]` are not normalized or rendered as formulas; Obsidian itself does not treat them as math delimiters.

## Expected Pipeline

- Preview: host MathJax CHTML (`<mjx-container jax="CHTML">`).
- Copy and multi-platform export: rasterized PNG, never raw CHTML.
- WeChat draft sync: PNG uploaded to WeChat, never raw CHTML or a local `data:` image.
- Invalid TeX must be visible as an error or block publishing; it must not silently disappear.

## Inline Math

Here is an inline equation: $E = mc^2$.

And another one: $e^{i\pi} + 1 = 0$.

Inline formulas should share the surrounding text baseline without clipping superscripts or radicals.

## Block Math

$$
\int_{-\infty}^{\infty} e^{-x^2} dx = \sqrt{\pi}
$$

## Fractions, Roots, Integrals

$$
\frac{a+b}{c+d} + \sqrt{x^2+y^2} = \int_0^1 f(t)\,dt
$$

## Matrices

$$
\begin{pmatrix}
a & b \\
c & d
\end{pmatrix}
$$

$$
\begin{array}{c|c}
1 & 2 \\
\hline
3 & 4
\end{array}
$$

## Cases

$$
f(x)=\begin{cases}
x^2, & x \ge 0 \\
-x, & x < 0
\end{cases}
$$

## Multi-line Alignment

$$
\begin{aligned}
\nabla \cdot \mathbf{E} &= \frac{\rho}{\varepsilon_0} \\
\nabla \cdot \mathbf{B} &= 0 \\
\nabla \times \mathbf{E} &= -\frac{\partial \mathbf{B}}{\partial t}
\end{aligned}
$$

## Macros and Formatting

$$
\cancel{x} + \boldsymbol{\alpha}\cdot\boldsymbol{\beta}
\quad \color{red}{A}
\quad \xlongequal[below]{above}
$$

## Escaping and Code

Price is $100 and this stays text.

Escaped dollars: \$x\$ stays text.

Inline code: `$x$`.

```md
$inside-code$
$$inside-code-block$$
```

## Manual Acceptance

1. Open this note and confirm every preview formula is CHTML and visually complete.
2. Use "复制到公众号" and inspect the clipboard HTML: it must contain `data-owc-math-image="1"` images and no `mjx-container`.
3. Sync to a real WeChat draft and confirm the draft succeeds; the final draft gate must reject any residual CHTML or non-uploaded image.
4. Repeat the copy check in a popout window and on mobile.
