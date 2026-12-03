# /// script
# requires-python = ">=3.11"
# dependencies = ["pypdfium2==5.15.2", "pillow==13.0.0"]
# ///

import argparse
from contextlib import closing
import json
import re
from pathlib import Path

import pypdfium2


def reference(question):
    lecture = question.get("slideLecture", question["lecture"])
    if question["page"]:
        return lecture, question["page"]
    if question.get("slideSourcePage"):
        return question.get("slideSourceLecture", lecture), question["slideSourcePage"]
    additional = question.get("additionalSlideSources", [])
    if additional:
        return additional[0]["lecture"], additional[0]["page"]
    return None


def render(bank, pdf_directory):
    slides = bank["sourceFiles"]["slides"]
    pages = {}
    for question in bank["questions"]:
        source = reference(question)
        if source is None:
            continue
        lecture, page = source
        filename = slides[str(lecture)]
        if not re.fullmatch(r"slides/[A-Za-z0-9_-]+\.pdf", filename):
            raise ValueError(f"Invalid slide deck path: {filename}")
        pages.setdefault(filename, set()).add(page)

    output = pdf_directory / "slide-previews"
    output.mkdir(exist_ok=True)
    written = 0
    for filename, selected in sorted(pages.items()):
        pdf_path = pdf_directory / filename
        with pypdfium2.PdfDocument(pdf_path) as document:
            for page_number in sorted(selected):
                if not 1 <= page_number <= len(document):
                    raise ValueError(f"{filename} has no page {page_number}")
                with closing(document[page_number - 1]) as page:
                    width, height = page.get_size()
                    scale = min(1440 / width, 1050 / height)
                    with closing(page.render(scale=scale, fill_color=(255, 255, 255, 255))) as bitmap:
                        image = bitmap.to_pil().convert("RGB")
                        image.save(output / f"{pdf_path.stem}-{page_number}.webp", quality=83, method=5)
                written += 1
    return written


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Render the reference slide for each study question.")
    parser.add_argument("bank", type=Path)
    parser.add_argument("pdf_directory", type=Path)
    arguments = parser.parse_args()
    question_bank = json.loads(arguments.bank.read_text(encoding="utf-8"))
    print(f"Rendered {render(question_bank, arguments.pdf_directory)} slide previews.")
