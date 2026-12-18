import {
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFOptionList,
  PDFRadioGroup,
  PDFTextField,
} from 'pdf-lib'

export type AcroFieldKind = 'text' | 'checkbox' | 'dropdown' | 'radio'

export interface AcroFieldWidget {
  id: string
  fieldName: string
  kind: AcroFieldKind
  pageIndex: number
  x: number
  y: number
  w: number
  h: number
  value: string | boolean
  options?: string[]
  optionValue?: string // for radio widgets representing a specific choice
  multiline?: boolean
}

/**
 * Extracts interactive AcroForm fields and their page-relative top-left geometry
 * from a PDF using pdf-lib. Returns [] safely for flat PDFs without forms.
 */
export async function extractAcroFormFields(bytes: Uint8Array): Promise<AcroFieldWidget[]> {
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true })
    const form = doc.getForm()
    const fields = form.getFields()
    if (!fields.length) return []

    const pages = doc.getPages()
    const out: AcroFieldWidget[] = []

    for (const field of fields) {
      const name = field.getName()
      const widgets = field.acroField.getWidgets()
      if (!widgets.length) continue

      let kind: AcroFieldKind | null = null
      let value: string | boolean = ''
      let options: string[] | undefined
      let multiline = false

      if (field instanceof PDFTextField) {
        kind = 'text'
        value = field.getText() ?? ''
        multiline = field.isMultiline()
      } else if (field instanceof PDFCheckBox) {
        kind = 'checkbox'
        value = field.isChecked()
      } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
        kind = 'dropdown'
        options = field.getOptions()
        value = field.getSelected()[0] ?? ''
      } else if (field instanceof PDFRadioGroup) {
        kind = 'radio'
        options = field.getOptions()
        value = field.getSelected() ?? ''
      }

      if (!kind) continue

      widgets.forEach((widget, wIdx) => {
        const pRef = widget.P()
        let pageIndex = pRef ? pages.findIndex(p => p.ref === pRef) : -1
        if (pageIndex < 0) pageIndex = 0
        const page = pages[pageIndex]
        if (!page) return

        const pageH = page.getHeight()
        const rect = widget.getRectangle()
        if (rect.width <= 0 || rect.height <= 0) return

        const radioVal = kind === 'radio' && options ? options[wIdx] ?? widget.getOnValue()?.decodeText() : undefined

        out.push({
          id: `${name}::${wIdx}`,
          fieldName: name,
          kind,
          pageIndex,
          x: rect.x,
          y: pageH - (rect.y + rect.height),
          w: rect.width,
          h: rect.height,
          value,
          options,
          optionValue: radioVal,
          multiline,
        })
      })
    }

    return out
  } catch {
    return []
  }
}

/**
 * Applies user-entered form values back into the PDF's AcroForm dictionary
 * and optionally flattens interactive widgets into static page graphics.
 */
export async function applyAcroFormValues(
  bytes: Uint8Array,
  values: Record<string, string | boolean>,
  flatten = false,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true })
  const form = doc.getForm()

  for (const [name, val] of Object.entries(values)) {
    try {
      const field = form.getField(name)
      if (field instanceof PDFTextField) {
        field.setText(String(val ?? ''))
      } else if (field instanceof PDFCheckBox) {
        if (val) field.check()
        else field.uncheck()
      } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
        if (val) field.select(String(val))
        else field.clear()
      } else if (field instanceof PDFRadioGroup) {
        if (val) field.select(String(val))
        else field.clear()
      }
    } catch {
      // Skip fields that no longer exist or reject value
    }
  }

  try {
    form.updateFieldAppearances()
  } catch {
    // Ignore fonts that cannot regenerate appearances automatically
  }

  if (flatten) {
    try {
      form.flatten()
    } catch {
      // Ignore flatten errors on unsupported widgets
    }
  }

  return new Uint8Array(await doc.save())
}
