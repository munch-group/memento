
Deploy via GitHub Actions Artifacts (No gh-pages branch needed)

This is the modern, recommended approach if you want GitHub Actions to render your site. It eliminates the gh-pages branch and _publish.yml file completely.
1. Change your GitHub Pages source: In your repository on GitHub, go to Settings → Pages, and change Source from Deploy from a branch to GitHub Actions.
2. Add a workflow file: Create .github/workflows/publish.yml using GitHub's native Pages actions alongside quarto render:
Create the workflow file to check out the code, install Quarto with quarto-dev/quarto-actions/setup@v2, run quarto render, and deploy the _site folder using actions/configure-pages, actions/upload-pages-artifact, and actions/deploy-pages. (Be sure to grant pages: write and id-token: write permissions in the workflow.)
3. Push to main: Commit your Quarto project (with execute: freeze: auto in _quarto.yml if you have R/Python code) and push. GitHub Actions will build and deploy the site automatically without ever running quarto publish.