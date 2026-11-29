import { render, screen, fireEvent } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { MemoryRouter } from "react-router-dom";
import type { MenuOffer } from "../../application/catalog";
import { OfferCard } from "./OfferCard";
import { OfferCommercialInfo } from "./OfferCommercialInfo";
import { SlotModal } from "./SlotModal";
import { OptionModal, type OptionDraft } from "./OptionModal";
import { CompositionEditor } from "./CompositionEditor";
import { SlotCard, type SlotDraft } from "./SlotCard";
import { SlotOptionItem } from "./SlotOptionItem";

test("FE-07 typing immediately after assignment preserves the selected source before local effects synchronize", () => {
  const save = jest.fn();
  function AssignmentHarness() {
    const [draft, setDraft] = useState<OptionDraft | null>(null);
    const [assigned, setAssigned] = useState(false);
    useLayoutEffect(() => {
      if (assigned) fireEvent.change(screen.getByLabelText("Nombre mostrado"), { target: { value: "Etiqueta propia" } });
    }, [assigned]);
    return <>
      <button onClick={() => {
        setDraft({ sourceType: "RECIPE", displayName: "", status: "ACTIVE", recipeId: "recipe-1", recipeName: "Receta elegida" });
        setAssigned(true);
      }}>Asignar receta</button>
      <OptionModal isOpen slotName="Principal" initialData={draft} onChangeDraft={setDraft}
        onSave={save} onClose={jest.fn()} onOpenRecipePicker={jest.fn()} />
    </>;
  }
  render(<AssignmentHarness />);
  fireEvent.click(screen.getByRole("button", { name: "Asignar receta" }));
  expect(screen.getByLabelText("Nombre mostrado")).toHaveValue("Etiqueta propia");
  expect(screen.getByText("Receta asignada: Receta elegida")).toBeVisible();
  const submit = screen.getByRole("button", { name: "Guardar opción" });
  expect(submit).toBeEnabled();
  fireEvent.click(submit);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ sourceType: "RECIPE", recipeId: "recipe-1", displayName: "Etiqueta propia" }));
});

test("FE-07 saving immediately after recipe reassignment keeps the new recipe and assignment intent", () => {
  const save = jest.fn();
  function AssignmentHarness() {
    const [draft, setDraft] = useState<OptionDraft>({ optionId: "option-1", originalSourceType: "RECIPE",
      sourceType: "RECIPE", recipeId: "old", displayName: "Etiqueta", status: "ACTIVE" });
    const [assigned, setAssigned] = useState(false);
    useLayoutEffect(() => {
      if (assigned) fireEvent.submit(screen.getByRole("button", { name: "Guardar opción" }).closest("form")!);
    }, [assigned]);
    return <>
      <button onClick={() => {
        setDraft(previous => ({ ...previous, recipeId: "new", hasRecipeAssignmentIntent: true, recipeAssignmentToken: "assignment" }));
        setAssigned(true);
      }}>Reasignar receta</button>
      <OptionModal isOpen slotName="Principal" initialData={draft} onChangeDraft={setDraft}
        onSave={save} onClose={jest.fn()} onOpenRecipePicker={jest.fn()} />
    </>;
  }
  render(<AssignmentHarness />);
  fireEvent.click(screen.getByRole("button", { name: "Reasignar receta" }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ recipeId: "new", hasRecipeAssignmentIntent: true, recipeAssignmentToken: "assignment" }));
});

describe("OfferCard Component", () => {
  const baseOffer: MenuOffer = {
    id: "offer-1",
    entryId: "entry-1",
    entryName: "Hamburguesa Clásica",
    presentationTag: "Individual",
    basePrice: 150,
    status: "ACTIVE",
    image: {
      id: "img-1",
      url: "https://example.com/broken.jpg",
      thumbnailUrl: "https://example.com/broken-thumb.jpg",
    },
    slotCount: 1,
  };

  test("shows fallback placeholder when existing image URL fails to load and retries when URL changes", () => {
    const { rerender } = render(
      <MemoryRouter>
        <OfferCard
          offer={baseOffer}
          busy={false}
          returnTo="/entries/entry-1/offers"
          catalogReturnTo="/"
          onStatusChange={jest.fn()}
          onDelete={jest.fn()}
        />
      </MemoryRouter>
    );

    const initialImg = screen.getByRole("img", { name: "Imagen de la oferta Individual" });
    expect(initialImg).toHaveAttribute("src", "https://example.com/broken-thumb.jpg");
    expect(screen.queryByText("Imagen de la oferta")).not.toBeInTheDocument();

    // Image load fails -> fallback placeholder is shown
    fireEvent.error(initialImg);
    expect(screen.queryByRole("img", { name: "Imagen de la oferta Individual" })).not.toBeInTheDocument();
    expect(screen.getByText("Imagen de la oferta")).toBeVisible();

    // Re-rendering with the same broken URL keeps the fallback
    rerender(
      <MemoryRouter>
        <OfferCard
          offer={{ ...baseOffer }}
          busy={false}
          returnTo="/entries/entry-1/offers"
          catalogReturnTo="/"
          onStatusChange={jest.fn()}
          onDelete={jest.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.queryByRole("img", { name: "Imagen de la oferta Individual" })).not.toBeInTheDocument();
    expect(screen.getByText("Imagen de la oferta")).toBeVisible();

    // Re-rendering with a new image URL resets fallback and attempts loading the new URL
    rerender(
      <MemoryRouter>
        <OfferCard
          offer={{
            ...baseOffer,
            image: {
              id: "img-2",
              url: "https://example.com/recovered.jpg",
              thumbnailUrl: "https://example.com/recovered-thumb.jpg",
            },
          }}
          busy={false}
          returnTo="/entries/entry-1/offers"
          catalogReturnTo="/"
          onStatusChange={jest.fn()}
          onDelete={jest.fn()}
        />
      </MemoryRouter>
    );

    const recoveredImg = screen.getByRole("img", { name: "Imagen de la oferta Individual" });
    expect(recoveredImg).toHaveAttribute("src", "https://example.com/recovered-thumb.jpg");
    expect(screen.queryByText("Imagen de la oferta")).not.toBeInTheDocument();
  });
});

describe("OfferCommercialInfo Component", () => {
  test("handles drag and drop for image upload and shows creation draft status notice", () => {
    const handleDropImage = jest.fn();
    const handleSelectImage = jest.fn();
    const handlePresentationTagChange = jest.fn();
    const handleBasePriceChange = jest.fn();
    const handleStatusChange = jest.fn();

    render(
      <OfferCommercialInfo
        presentationTag="Combo"
        onPresentationTagChange={handlePresentationTagChange}
        basePrice="120"
        onBasePriceChange={handleBasePriceChange}
        onStatusChange={handleStatusChange}
        desiredStatus="ACTIVE"
        hasActiveSlot={true}
        isEditing={false}
        existingImage={null}
        previewUrl=""
        onSelectImage={handleSelectImage}
        onDropImage={handleDropImage}
        imageError=""
        imageValidating={false}
      />
    );

    expect(
      screen.getByText(
        "La oferta se crea inactiva. Guardar la composición no la activa; podrás solicitar su activación después."
      )
    ).toBeVisible();

    const dropzone = screen.getByRole("button", {
      name: "Seleccionar o arrastrar imagen de la oferta",
    });
    expect(screen.getByText("JPEG, PNG o WebP. Máximo 10 MiB y 4096 × 4096 px.")).toBeVisible();
    expect(document.querySelector('input[type="file"]')).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");

    fireEvent.dragOver(dropzone);

    const file = new File(["bytes"], "offer.png", { type: "image/png" });
    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [file],
      },
    });

    expect(handleDropImage).toHaveBeenCalledWith(file);
  });

  test("renders status controls in editing mode and distinguishes draft from server acceptance without promising automatic activation", () => {
    const handleStatusChange = jest.fn();

    const { rerender } = render(
      <OfferCommercialInfo
        presentationTag="Combo"
        onPresentationTagChange={jest.fn()}
        basePrice="150"
        onBasePriceChange={jest.fn()}
        onStatusChange={handleStatusChange}
        desiredStatus="ACTIVE"
        hasActiveSlot={true}
        isEditing={true}
        existingImage={{ id: "img-1", url: "https://example.com/img.png" }}
        previewUrl=""
        onSelectImage={jest.fn()}
        onDropImage={jest.fn()}
        imageError=""
        imageValidating={false}
      />
    );

    expect(
      screen.getByText(
        "El borrador tiene un grupo con opciones activas. Al guardar solicitarás la activación; sólo se aplicará si la composición cumple los requisitos."
      )
    ).toBeVisible();
    expect(
      screen.queryByText(/cumple las condiciones para permanecer activa/i)
    ).not.toBeInTheDocument();

    const inactiveRadio = screen.getByLabelText("Inactiva");
    fireEvent.click(inactiveRadio);
    expect(handleStatusChange).toHaveBeenCalledWith("INACTIVE");

    // Re-render as auto-inactive (desired ACTIVE but hasActiveSlot is false)
    rerender(
      <OfferCommercialInfo
        presentationTag="Combo"
        onPresentationTagChange={jest.fn()}
        basePrice="150"
        onBasePriceChange={jest.fn()}
        onStatusChange={handleStatusChange}
        desiredStatus="ACTIVE"
        hasActiveSlot={false}
        isEditing={true}
        existingImage={{ id: "img-1", url: "https://example.com/img.png" }}
        previewUrl=""
        onSelectImage={jest.fn()}
        onDropImage={jest.fn()}
        imageError=""
        imageValidating={false}
      />
    );

    const warningAlert = screen.getByRole("alert");
    expect(warningAlert).toHaveTextContent(
      "Sin un grupo con opciones activas, la oferta se guardará inactiva. Añade opciones activas para solicitar su activación. Guardar no garantiza que se acepte la solicitud."
    );
    expect(screen.queryByText(/Se activará automáticamente/i)).not.toBeInTheDocument();
  });

  test("activates file input selector via keyboard Enter and Space when enabled", () => {
    render(
      <OfferCommercialInfo
        presentationTag=""
        onPresentationTagChange={jest.fn()}
        basePrice=""
        onBasePriceChange={jest.fn()}
        onStatusChange={jest.fn()}
        desiredStatus="INACTIVE"
        hasActiveSlot={false}
        isEditing={false}
        existingImage={null}
        previewUrl=""
        onSelectImage={jest.fn()}
        onDropImage={jest.fn()}
        imageError=""
        imageValidating={false}
        disabled={false}
      />
    );

    const dropzone = screen.getByRole("button", {
      name: "Seleccionar o arrastrar imagen de la oferta",
    });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

    expect(dropzone).toBeEnabled();
    expect(fileInput).toBeEnabled();

    const clickSpy = jest.spyOn(fileInput, "click");
    try {
      fireEvent.keyDown(dropzone, { key: "Enter" });
      expect(clickSpy).toHaveBeenCalledTimes(1);

      fireEvent.keyDown(dropzone, { key: " " });
      expect(clickSpy).toHaveBeenCalledTimes(2);

      fireEvent.click(dropzone);
      expect(clickSpy).toHaveBeenCalledTimes(3);
    } finally {
      clickSpy.mockRestore();
    }
  });

  test("blocks click, keyboard, file input change, and drag-and-drop during image validation and saving", () => {
    const handleSelectImage = jest.fn();
    const handleDropImage = jest.fn();

    const { rerender } = render(
      <OfferCommercialInfo
        presentationTag=""
        onPresentationTagChange={jest.fn()}
        basePrice=""
        onBasePriceChange={jest.fn()}
        onStatusChange={jest.fn()}
        desiredStatus="INACTIVE"
        hasActiveSlot={false}
        isEditing={false}
        existingImage={null}
        previewUrl=""
        onSelectImage={handleSelectImage}
        onDropImage={handleDropImage}
        imageError="Error de imagen"
        imageValidating={true}
        disabled={false}
      />
    );

    expect(screen.getByText("Validando imagen…")).toBeVisible();
    expect(screen.getByText("Error de imagen")).toBeVisible();

    const dropzone = screen.getByRole("button", {
      name: "Seleccionar o arrastrar imagen de la oferta",
    });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["bytes"], "offer.png", { type: "image/png" });

    expect(dropzone).toBeDisabled();
    expect(fileInput).toBeDisabled();

    const clickSpy = jest.spyOn(fileInput, "click");
    try {
      fireEvent.click(dropzone);
      fireEvent.keyDown(dropzone, { key: "Enter" });
      fireEvent.keyDown(dropzone, { key: " " });
      fireEvent.change(fileInput, { target: { files: [file] } });
      fireEvent.drop(dropzone, { dataTransfer: { files: [file] } });

      expect(clickSpy).not.toHaveBeenCalled();
      expect(handleSelectImage).not.toHaveBeenCalled();
      expect(handleDropImage).not.toHaveBeenCalled();

      // Also verify blocking when saving (disabled = true, imageValidating = false)
      rerender(
        <OfferCommercialInfo
          presentationTag=""
          onPresentationTagChange={jest.fn()}
          basePrice=""
          onBasePriceChange={jest.fn()}
          onStatusChange={jest.fn()}
          desiredStatus="INACTIVE"
          hasActiveSlot={false}
          isEditing={false}
          existingImage={null}
          previewUrl=""
          onSelectImage={handleSelectImage}
          onDropImage={handleDropImage}
          imageError=""
          imageValidating={false}
          disabled={true}
        />
      );

      expect(dropzone).toBeDisabled();
      expect(fileInput).toBeDisabled();

      fireEvent.click(dropzone);
      fireEvent.keyDown(dropzone, { key: "Enter" });
      fireEvent.keyDown(dropzone, { key: " " });
      fireEvent.change(fileInput, { target: { files: [file] } });
      fireEvent.drop(dropzone, { dataTransfer: { files: [file] } });

      expect(clickSpy).not.toHaveBeenCalled();
      expect(handleSelectImage).not.toHaveBeenCalled();
      expect(handleDropImage).not.toHaveBeenCalled();
    } finally {
      clickSpy.mockRestore();
    }
  });

  test("handles file input change and renders preview", () => {
    const handleSelectImage = jest.fn();
    const handlePresentationTag = jest.fn();
    const handleBasePrice = jest.fn();

    const { rerender } = render(
      <OfferCommercialInfo
        presentationTag="Combo"
        onPresentationTagChange={handlePresentationTag}
        basePrice="120"
        onBasePriceChange={handleBasePrice}
        onStatusChange={jest.fn()}
        desiredStatus="ACTIVE"
        hasActiveSlot={true}
        isEditing={false}
        existingImage={null}
        previewUrl=""
        onSelectImage={handleSelectImage}
        onDropImage={jest.fn()}
        imageError=""
        imageValidating={false}
      />
    );

    fireEvent.change(screen.getByLabelText(/Etiqueta de presentación/), { target: { value: "Familiar" } });
    expect(handlePresentationTag).toHaveBeenCalledWith("Familiar");

    fireEvent.change(screen.getByLabelText(/Precio base/), { target: { value: "199" } });
    expect(handleBasePrice).toHaveBeenCalledWith("199");

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["dummy"], "burger.jpg", { type: "image/jpeg" });
    fireEvent.change(fileInput, { target: { files: [file] } });
    expect(handleSelectImage).toHaveBeenCalledTimes(1);

    rerender(
      <OfferCommercialInfo
        presentationTag="Combo"
        onPresentationTagChange={handlePresentationTag}
        basePrice="120"
        onBasePriceChange={handleBasePrice}
        onStatusChange={jest.fn()}
        desiredStatus="ACTIVE"
        hasActiveSlot={true}
        isEditing={false}
        existingImage={null}
        previewUrl="blob:http://localhost/dummy-url"
        onSelectImage={handleSelectImage}
        onDropImage={jest.fn()}
        imageError=""
        imageValidating={false}
      />
    );
    expect(screen.getByAltText("Vista previa de la oferta")).toBeVisible();
    expect(screen.getByText("Cambiar imagen")).toBeVisible();
  });

  test("handles drop event with no files gracefully", () => {
    const handleDropImage = jest.fn();
    render(
      <OfferCommercialInfo
        presentationTag=""
        onPresentationTagChange={jest.fn()}
        basePrice=""
        onBasePriceChange={jest.fn()}
        onStatusChange={jest.fn()}
        desiredStatus="INACTIVE"
        hasActiveSlot={false}
        isEditing={true}
        existingImage={null}
        previewUrl=""
        onSelectImage={jest.fn()}
        onDropImage={handleDropImage}
        imageError=""
        imageValidating={false}
      />
    );

    const dropzone = screen.getByRole("button", {
      name: "Seleccionar o arrastrar imagen de la oferta",
    });
    fireEvent.drop(dropzone, { dataTransfer: { files: [] } });
    expect(handleDropImage).not.toHaveBeenCalled();

    expect(screen.getByLabelText("Inactiva")).toBeChecked();
  });
});

describe("SlotModal Component", () => {
  test("closes on Escape key and close button click", () => {
    const handleClose = jest.fn();
    render(
      <SlotModal isOpen={true} initialData={null} onSave={jest.fn()} onClose={handleClose} />
    );

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(handleClose).toHaveBeenCalledTimes(1);

    const closeBtn = screen.getByRole("button", { name: "Cerrar modal de grupo" });
    fireEvent.click(closeBtn);
    expect(handleClose).toHaveBeenCalledTimes(2);
  });

  test("validates required name and valid quantity", () => {
    const handleSave = jest.fn();
    render(
      <SlotModal isOpen={true} initialData={null} onSave={handleSave} onClose={jest.fn()} />
    );

    const submitBtn = screen.getByRole("button", { name: "Guardar grupo" });
    expect(screen.getByLabelText("Rondas de selección")).toHaveAccessibleDescription("Indica cuántas veces se elige entre las opciones de este grupo.");

    // Submit empty name
    fireEvent.click(submitBtn);
    expect(screen.getByText("El nombre del grupo es obligatorio.")).toBeVisible();
    expect(handleSave).not.toHaveBeenCalled();

    // Set name but invalid quantity
    fireEvent.change(screen.getByLabelText("Nombre del grupo"), {
      target: { value: "Postre" },
    });
    fireEvent.change(screen.getByLabelText(/Rondas de selección/), {
      target: { value: "0" },
    });
    fireEvent.click(submitBtn);
    expect(screen.getByText("Escribe un número entero de rondas de selección, igual o mayor que 1.")).toBeVisible();

    // Now set valid quantity
    fireEvent.change(screen.getByLabelText(/Rondas de selección/), {
      target: { value: "1" },
    });
    fireEvent.click(submitBtn);
    expect(handleSave).toHaveBeenCalledWith({
      name: "Postre",
      quantity: 1,
      course: null,
    });
  });

  test("populates initialData for editing", () => {
    const handleSave = jest.fn();
    render(
      <SlotModal
        isOpen={true}
        initialData={{ name: "Entrada fría", quantity: 2, course: "entrada" }}
        onSave={handleSave}
        onClose={jest.fn()}
      />
    );

    expect(screen.getByRole("heading", { name: "Editar grupo" })).toBeVisible();
    expect(screen.getByDisplayValue("Entrada fría")).toBeVisible();
    expect(screen.getByDisplayValue("2")).toBeVisible();
    expect(screen.getByDisplayValue("Entrada")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Guardar grupo" }));
    expect(handleSave).toHaveBeenCalledWith({
      name: "Entrada fría",
      quantity: 2,
      course: "entrada",
    });
  });

  test("returns null when isOpen is false", () => {
    const { container } = render(
      <SlotModal isOpen={false} initialData={null} onSave={jest.fn()} onClose={jest.fn()} />
    );
    expect(container.firstChild).toBeNull();
  });

  test("closes when Cancel button is clicked", () => {
    const handleClose = jest.fn();
    render(
      <SlotModal isOpen={true} initialData={null} onSave={jest.fn()} onClose={handleClose} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(handleClose).toHaveBeenCalled();
  });

  test("allows selecting course and validating positive quantity", () => {
    const handleSave = jest.fn();
    render(
      <SlotModal isOpen={true} initialData={null} onSave={handleSave} onClose={jest.fn()} />
    );

    fireEvent.change(screen.getByLabelText("Nombre del grupo"), { target: { value: "Bebidas" } });
    fireEvent.change(screen.getByLabelText(/Curso/), { target: { value: "bebida" } });
    fireEvent.change(screen.getByLabelText(/Rondas de selección/), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar grupo" }));

    expect(handleSave).toHaveBeenCalledWith({
      name: "Bebidas",
      quantity: 3,
      course: "bebida",
    });
  });

  test("validates full conversion of rounds quantity without truncation: rejects 1.5, 0, negatives, and non-numeric; accepts 1e2 as 100 (O07, O38)", () => {
    const handleSave = jest.fn();
    render(
      <SlotModal isOpen={true} initialData={null} onSave={handleSave} onClose={jest.fn()} />
    );

    const submitBtn = screen.getByRole("button", { name: "Guardar grupo" });
    const nameInput = screen.getByLabelText("Nombre del grupo");
    const qtyInput = screen.getByLabelText(/Rondas de selección/);

    fireEvent.change(nameInput, { target: { value: "Acompañamiento" } });

    // Try float 1.5 -> rejected without truncation
    fireEvent.change(qtyInput, { target: { value: "1.5" } });
    fireEvent.click(submitBtn);
    expect(screen.getByText("Escribe un número entero de rondas de selección, igual o mayor que 1.")).toBeVisible();
    expect(handleSave).not.toHaveBeenCalled();

    // Try negative -> rejected
    fireEvent.change(qtyInput, { target: { value: "-1" } });
    fireEvent.click(submitBtn);
    expect(screen.getByText("Escribe un número entero de rondas de selección, igual o mayor que 1.")).toBeVisible();
    expect(handleSave).not.toHaveBeenCalled();

    // Try non-numeric -> rejected
    fireEvent.change(qtyInput, { target: { value: "abc" } });
    fireEvent.click(submitBtn);
    expect(screen.getByText("Escribe un número entero de rondas de selección, igual o mayor que 1.")).toBeVisible();
    expect(handleSave).not.toHaveBeenCalled();

    // Try 1e2 -> accepted as 100 without truncation
    fireEvent.change(qtyInput, { target: { value: "1e2" } });
    fireEvent.click(submitBtn);
    expect(handleSave).toHaveBeenCalledTimes(1);
    expect(handleSave).toHaveBeenCalledWith({
      name: "Acompañamiento",
      quantity: 100,
      course: null,
    });
  });
});

describe("OptionModal Component", () => {
  test("closes on Escape key and close button click", () => {
    const handleClose = jest.fn();
    render(
      <OptionModal
        isOpen={true}
        slotName="Bebidas"
        initialData={null}
        onSave={jest.fn()}
        onClose={handleClose}
        onOpenRecipePicker={jest.fn()}
      />
    );

    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(handleClose).toHaveBeenCalledTimes(1);

    const closeBtn = screen.getByRole("button", { name: "Cerrar modal de opción" });
    fireEvent.click(closeBtn);
    expect(handleClose).toHaveBeenCalledTimes(2);
  });

  test("disables submit until a source is selected", () => {
    const handleSave = jest.fn();
    render(
      <OptionModal
        isOpen={true}
        slotName="Plato Fuerte"
        initialData={null}
        onSave={handleSave}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText(/Nombre mostrado/), {
      target: { value: "Opcion Sin Origen" },
    });

    const submitBtn = screen.getByRole("button", { name: "Guardar opción" });
    expect(submitBtn).toBeDisabled();
  });

  test("renders inventory item source summary and allows editing option status", () => {
    const handleSave = jest.fn();
    const inventoryOption: OptionDraft = {
      optionId: "opt-1",
      displayName: "Refresco",
      status: "ACTIVE",
      sourceType: "INVENTORY_ITEM",
      inventoryItemId: "inv-1",
      inventoryItemName: "Refresco Cola",
      quantity: 1,
      unit: "lata",
    };

    render(
      <OptionModal
        isOpen={true}
        slotName="Bebidas"
        initialData={inventoryOption}
        onSave={handleSave}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
      />
    );

    expect(
      screen.getByText("Insumo de inventario: Refresco Cola (1 lata)")
    ).toBeVisible();

    // Toggle status to inactive
    fireEvent.click(screen.getByLabelText("Inactiva"));
    fireEvent.click(screen.getByRole("button", { name: "Guardar opción" }));

    expect(handleSave).toHaveBeenCalledWith(
      expect.objectContaining({
        ...inventoryOption,
        status: "INACTIVE",
      })
    );
  });

  test("returns null when isOpen is false", () => {
    const { container } = render(
      <OptionModal
        isOpen={false}
        slotName="Bebidas"
        initialData={null}
        onSave={jest.fn()}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  test("omits unavailable inventory selection without operations while recipe picker remains functional", () => {
    const handleOpenRecipePicker = jest.fn();
    const handleSave = jest.fn();
    const handleClose = jest.fn();
    render(
      <OptionModal
        isOpen={true}
        slotName="Bebidas"
        initialData={null}
        onSave={handleSave}
        onClose={handleClose}
        onOpenRecipePicker={handleOpenRecipePicker}
      />
    );

    expect(screen.queryByRole("button", { name: /Elegir artículo de inventario/ })).not.toBeInTheDocument();
    expect(document.getElementById("inventory-source-pending-hint")).not.toBeInTheDocument();
    expect(handleOpenRecipePicker).not.toHaveBeenCalled();
    expect(handleSave).not.toHaveBeenCalled();
    expect(handleClose).not.toHaveBeenCalled();
    expect(
      screen.getByText("Elige una receta de la biblioteca para esta opción.")
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Guardar opción" })).toBeDisabled();

    const recipeBtn = screen.getByRole("button", { name: /Elegir receta/ });
    expect(recipeBtn).toBeEnabled();
    fireEvent.click(recipeBtn);
    expect(handleOpenRecipePicker).toHaveBeenCalledTimes(1);
  });

  test("renders source summary with IDs when names are absent", () => {
    const recipeWithoutName: OptionDraft = {
      optionId: "opt-1",
      displayName: "",
      status: "ACTIVE",
      sourceType: "RECIPE",
      recipeId: "rec-999",
    };

    const { rerender } = render(
      <OptionModal
        isOpen={true}
        slotName="Plato"
        initialData={recipeWithoutName}
        onSave={jest.fn()}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
      />
    );
    expect(screen.getByText("Receta asignada sin nombre disponible.")).toBeVisible();
    expect(screen.getByText("rec-999")).not.toBeVisible();
    fireEvent.click(screen.getByText("Referencia de receta"));
    expect(screen.getByText("rec-999")).toBeVisible();

    const invWithoutName: OptionDraft = {
      optionId: "opt-2",
      displayName: "",
      status: "ACTIVE",
      sourceType: "INVENTORY_ITEM",
      inventoryItemId: "inv-999",
    };
    rerender(
      <OptionModal
        isOpen={true}
        slotName="Plato"
        initialData={invWithoutName}
        onSave={jest.fn()}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
      />
    );
    expect(screen.getByText("Insumo asignado sin nombre disponible.")).toBeVisible();
    expect(screen.getByText("inv-999")).not.toBeVisible();
    fireEvent.click(screen.getByText("Referencia de insumo"));
    expect(screen.getByText("inv-999")).toBeVisible();
  });

  test("validates recipe without recipeId and inventory item with non-positive quantity", () => {
    const handleSave = jest.fn();
    const recipeWithoutId: OptionDraft = {
      displayName: "Receta incompleta",
      status: "ACTIVE",
      sourceType: "RECIPE",
    };

    const { rerender } = render(
      <OptionModal
        isOpen={true}
        slotName="Plato"
        initialData={recipeWithoutId}
        onSave={handleSave}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Guardar opción" }));
    expect(screen.getByText("Debes elegir una receta de la biblioteca.")).toBeVisible();

    const invInvalid: OptionDraft = {
      displayName: "Item inválido",
      status: "ACTIVE",
      sourceType: "INVENTORY_ITEM",
      inventoryItemId: "inv-1",
      quantity: 0,
    };
    rerender(
      <OptionModal
        isOpen={true}
        slotName="Plato"
        initialData={invInvalid}
        onSave={handleSave}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Guardar opción" }));
    expect(screen.getByText("El artículo de inventario requiere una cantidad positiva.")).toBeVisible();
  });

  test("closes on Cancel button click", () => {
    const handleClose = jest.fn();
    render(
      <OptionModal
        isOpen={true}
        slotName="Bebidas"
        initialData={null}
        onSave={jest.fn()}
        onClose={handleClose}
        onOpenRecipePicker={jest.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(handleClose).toHaveBeenCalled();
  });

  test("validates inventory item requiring positive quantity and authoritative non-empty unit (O09, O10, O38)", () => {
    const handleSave = jest.fn();
    const invWithoutUnit: OptionDraft = {
      displayName: "Refresco",
      status: "ACTIVE",
      sourceType: "INVENTORY_ITEM",
      inventoryItemId: "inv-soda",
      quantity: 1,
      unit: "   ",
    };

    const { rerender } = render(
      <OptionModal
        isOpen={true}
        slotName="Bebidas"
        initialData={invWithoutUnit}
        onSave={handleSave}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Guardar opción" }));
    expect(screen.getByText("El artículo de inventario requiere una unidad autoritativa.")).toBeVisible();
    expect(handleSave).not.toHaveBeenCalled();

    // Now provide valid unit and quantity
    const invValid: OptionDraft = {
      displayName: "Refresco",
      status: "ACTIVE",
      sourceType: "INVENTORY_ITEM",
      inventoryItemId: "inv-soda",
      inventoryItemName: "Refresco de Cola",
      quantity: 2,
      unit: "lata",
    };

    rerender(
      <OptionModal
        isOpen={true}
        slotName="Bebidas"
        initialData={invValid}
        onSave={handleSave}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Guardar opción" }));
    expect(handleSave).toHaveBeenCalledTimes(1);
    expect(handleSave).toHaveBeenCalledWith({
      displayName: "Refresco",
      status: "ACTIVE",
      sourceType: "INVENTORY_ITEM",
      inventoryItemId: "inv-soda",
      inventoryItemName: "Refresco de Cola",
      quantity: 2,
      unit: "lata",
    });
  });

  test("in creation mode does not offer INACTIVE status and locks to ACTIVE (O15)", () => {
    const handleSave = jest.fn();
    const recipeOpt: OptionDraft = {
      displayName: "Taco de pastor",
      status: "ACTIVE",
      sourceType: "RECIPE",
      recipeId: "rec-1",
      recipeName: "Tacos",
    };

    const { rerender } = render(
      <OptionModal
        isOpen={true}
        slotName="Tacos"
        initialData={recipeOpt}
        isCreateMode={true}
        onSave={handleSave}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
      />
    );

    expect(screen.queryByRole("radio", { name: /Inactiva/ })).not.toBeInTheDocument();
    expect(screen.getByText("Las opciones se crean activas por defecto.")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Guardar opción" }));
    expect(handleSave).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "ACTIVE",
      })
    );

    // In edit mode (isCreateMode=false), status choices are offered
    rerender(
      <OptionModal
        isOpen={true}
        slotName="Tacos"
        initialData={recipeOpt}
        isCreateMode={false}
        onSave={handleSave}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
      />
    );
    expect(screen.getByRole("radio", { name: /Inactiva/ })).toBeInTheDocument();
  });

  test("routes native cancel by task step and restores focus when recipe selection returns (O19, O34)", () => {
    const handleClose = jest.fn();
    const { rerender } = render(
      <OptionModal
        isOpen={true}
        slotName="Bebidas"
        initialData={null}
        isNestedPickerOpen={true}
        onSave={jest.fn()}
        onClose={handleClose}
        onOpenRecipePicker={jest.fn()}
      />
    );

    // Escape while nested picker is open does NOT close OptionModal
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(handleClose).not.toHaveBeenCalled();

    // Nested picker closes -> focus restores to "Elegir receta" button
    rerender(
      <OptionModal
        isOpen={true}
        slotName="Bebidas"
        initialData={null}
        isNestedPickerOpen={false}
        onSave={jest.fn()}
        onClose={handleClose}
        onOpenRecipePicker={jest.fn()}
      />
    );
    const pickerBtn = screen.getByRole("button", { name: /Elegir receta/ });
    expect(document.activeElement).toBe(pickerBtn);

    // Now Escape closes OptionModal
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  test("triggers onOpenInventoryPicker and allows editing direct inventory quantity and read-only unit", () => {
    const handleOpenInventoryPicker = jest.fn();
    const handleChangeDraft = jest.fn();
    const handleSave = jest.fn();
    const invDraft: OptionDraft = {
      displayName: "Refresco",
      status: "ACTIVE",
      sourceType: "INVENTORY_ITEM",
      inventoryItemId: "inv-23",
      inventoryItemName: "Refresco de Cola 355ml",
      quantity: 1,
      unit: "pza",
    };

    render(
      <OptionModal
        isOpen={true}
        slotName="Bebidas"
        initialData={invDraft}
        onSave={handleSave}
        onClose={jest.fn()}
        onOpenRecipePicker={jest.fn()}
        onOpenInventoryPicker={handleOpenInventoryPicker}
        onChangeDraft={handleChangeDraft}
      />
    );

    const invBtn = screen.getByRole("button", { name: /Elegir artículo de inventario/ });
    expect(invBtn).toBeEnabled();
    fireEvent.click(invBtn);
    expect(handleOpenInventoryPicker).toHaveBeenCalledTimes(1);

    const qtyInput = screen.getByLabelText("Cantidad del artículo");
    const unitInput = screen.getByLabelText("Unidad de medida");
    expect(qtyInput).toHaveValue(1);
    expect(unitInput).toHaveValue("pza");
    expect(unitInput).toHaveAttribute("readonly");

    fireEvent.change(qtyInput, { target: { value: "2.5" } });
    expect(handleChangeDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "INVENTORY_ITEM",
        inventoryItemId: "inv-23",
        quantity: 2.5,
        unit: "pza",
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "Guardar opción" }));
    expect(handleSave).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "INVENTORY_ITEM",
        inventoryItemId: "inv-23",
        inventoryItemName: "Refresco de Cola 355ml",
        quantity: 2.5,
        unit: "pza",
      })
    );
  });
});

describe("SlotOptionItem Component", () => {
  test("renders recipe option with default label, coherent accessible status, and updates state on toggle", () => {
    const handleEdit = jest.fn();
    const handleDelete = jest.fn();
    const handleToggle = jest.fn();

    const option: OptionDraft = {
      displayName: "",
      status: "ACTIVE",
      sourceType: "RECIPE",
      recipeId: "rec-1",
      recipeName: "Papas Fritas",
    };

    const { rerender } = render(
      <SlotOptionItem
        option={option}
        optionIndex={0}
        onEdit={handleEdit}
        onDelete={handleDelete}
        onToggleStatus={handleToggle}
      />
    );

    expect(screen.getByText("Papas Fritas")).toBeVisible();
    expect(screen.getByText("Receta")).toBeVisible();

    const statusButton = screen.getByRole("button", {
      name: "Cambiar estado de Papas Fritas",
      pressed: true,
    });
    expect(statusButton).toHaveAttribute("aria-pressed", "true");
    expect(statusButton).toHaveTextContent("Desactivar");

    fireEvent.click(statusButton);
    expect(handleToggle).toHaveBeenCalledTimes(1);

    rerender(
      <SlotOptionItem
        option={{ ...option, status: "INACTIVE" }}
        optionIndex={0}
        onEdit={handleEdit}
        onDelete={handleDelete}
        onToggleStatus={handleToggle}
      />
    );

    const updatedStatusButton = screen.getByRole("button", {
      name: "Cambiar estado de Papas Fritas",
      pressed: false,
    });
    expect(updatedStatusButton).toHaveAttribute("aria-pressed", "false");
    expect(updatedStatusButton).toHaveTextContent("Activar");

    fireEvent.click(screen.getByRole("button", { name: "Editar opción Papas Fritas" }));
    expect(handleEdit).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Eliminar opción Papas Fritas" }));
    expect(handleDelete).toHaveBeenCalled();
  });

  test("renders inventory item without name and shows custom label, source reference, and inactive accessible state", () => {
    const option: OptionDraft = {
      displayName: "Refresco Mediano",
      status: "INACTIVE",
      sourceType: "INVENTORY_ITEM",
      inventoryItemId: "inv-1",
      quantity: 2,
    };

    render(
      <SlotOptionItem
        option={option}
        optionIndex={1}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onToggleStatus={jest.fn()}
        disabled={true}
      />
    );

    expect(screen.getByText("Refresco Mediano")).toBeVisible();
    expect(screen.getByText("Origen: Insumo de inventario")).toBeVisible();
    expect(screen.getByText("2 u")).toBeVisible();

    const statusButton = screen.getByRole("button", {
      name: "Cambiar estado de Refresco Mediano",
      pressed: false,
    });
    expect(statusButton).toHaveAttribute("aria-pressed", "false");
    expect(statusButton).toHaveTextContent("Activar");
    expect(statusButton).toBeDisabled();
  });
});

describe("SlotCard Component", () => {
  test("renders empty slot card without an administrative badge and triggers actions", () => {
    const handleEdit = jest.fn();
    const handleDelete = jest.fn();
    const handleAddOption = jest.fn();

    const slot: SlotDraft = {
      name: "Bebidas",
      quantity: 2,
      course: "bebida",
      options: [],
    };

    render(
      <SlotCard
        slot={slot}
        slotIndex={0}
        onEdit={handleEdit}
        onDelete={handleDelete}
        onAddOption={handleAddOption}
        onEditOption={jest.fn()}
        onDeleteOption={jest.fn()}
        onToggleOptionStatus={jest.fn()}
      />
    );

    expect(screen.getByText("Bebidas")).toBeVisible();
    expect(screen.getByText("2 rondas de selección")).toBeVisible();
    expect(screen.getByText("Bebida")).toBeVisible();
    expect(screen.queryByText("Inactivo")).not.toBeInTheDocument();
    expect(screen.getByText(/Este grupo aún no tiene opciones/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Editar grupo Bebidas" }));
    expect(handleEdit).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Eliminar grupo Bebidas" }));
    expect(handleDelete).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Agregar opción a Bebidas" }));
    expect(handleAddOption).toHaveBeenCalled();
  });

  test("renders slot card with option states and forwards option actions", () => {
    const handleEditOption = jest.fn();
    const handleDeleteOption = jest.fn();
    const handleToggleOptionStatus = jest.fn();

    const slot: SlotDraft = {
      name: "Plato Fuerte",
      quantity: 1,
      course: "plato fuerte",
      options: [
        {
          displayName: "Tacos",
          status: "ACTIVE",
          sourceType: "RECIPE",
          recipeName: "Tacos al Pastor",
        },
      ],
    };

    render(
      <SlotCard
        slot={slot}
        slotIndex={0}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
        onAddOption={jest.fn()}
        onEditOption={handleEditOption}
        onDeleteOption={handleDeleteOption}
        onToggleOptionStatus={handleToggleOptionStatus}
      />
    );

    expect(screen.getByText("1 ronda de selección")).toBeVisible();
    expect(screen.queryByText("Activo")).not.toBeInTheDocument();
    expect(screen.getByText("Activa")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Editar opción Tacos" }));
    expect(handleEditOption).toHaveBeenCalledWith(0);

    fireEvent.click(screen.getByRole("button", { name: "Eliminar opción Tacos" }));
    expect(handleDeleteOption).toHaveBeenCalledWith(0);

    fireEvent.click(screen.getByRole("button", { name: "Cambiar estado de Tacos" }));
    expect(handleToggleOptionStatus).toHaveBeenCalledWith(0);
  });
});

describe("CompositionEditor Component", () => {
  test("omits unavailable composition copy without operations while slot actions remain functional", () => {
    const handleAddSlot = jest.fn();
    const handleEditSlot = jest.fn();
    const handleDeleteSlot = jest.fn();
    const handleAddOption = jest.fn();
    const handleEditOption = jest.fn();
    const handleDeleteOption = jest.fn();
    const handleToggleOptionStatus = jest.fn();

    render(
      <CompositionEditor
        slots={[]}
        onAddSlot={handleAddSlot}
        onEditSlot={handleEditSlot}
        onDeleteSlot={handleDeleteSlot}
        onAddOption={handleAddOption}
        onEditOption={handleEditOption}
        onDeleteOption={handleDeleteOption}
        onToggleOptionStatus={handleToggleOptionStatus}
        disabled={false}
      />
    );

    expect(screen.queryByRole("button", { name: "Copiar composición desde otra oferta" })).not.toBeInTheDocument();
    expect(document.getElementById("copy-composition-pending-hint")).not.toBeInTheDocument();
    expect(handleAddSlot).not.toHaveBeenCalled();
    expect(handleEditSlot).not.toHaveBeenCalled();
    expect(handleDeleteSlot).not.toHaveBeenCalled();
    expect(handleAddOption).not.toHaveBeenCalled();
    expect(handleEditOption).not.toHaveBeenCalled();
    expect(handleDeleteOption).not.toHaveBeenCalled();
    expect(handleToggleOptionStatus).not.toHaveBeenCalled();

    const addGroupBtn = screen.getByRole("button", { name: "Agregar grupo" });
    expect(addGroupBtn).toBeEnabled();
    fireEvent.click(addGroupBtn);
    expect(handleAddSlot).toHaveBeenCalledTimes(1);
  });

  test("renders warning when no slots are present and triggers onAddSlot", () => {
    const handleAddSlot = jest.fn();

    render(
      <CompositionEditor
        slots={[]}
        onAddSlot={handleAddSlot}
        onEditSlot={jest.fn()}
        onDeleteSlot={jest.fn()}
        onAddOption={jest.fn()}
        onEditOption={jest.fn()}
        onDeleteOption={jest.fn()}
        onToggleOptionStatus={jest.fn()}
      />
    );

    expect(
      screen.getByText("La composición debe contener al menos un grupo con opciones válidas.")
    ).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Agregar grupo" }));
    expect(handleAddSlot).toHaveBeenCalled();
  });

  test("renders list of slots and forwards edit and delete slot events", () => {
    const handleEditSlot = jest.fn();
    const handleDeleteSlot = jest.fn();

    const slots: SlotDraft[] = [
      {
        name: "Entrada",
        quantity: 1,
        course: "entrada",
        options: [],
      },
    ];

    render(
      <CompositionEditor
        slots={slots}
        onAddSlot={jest.fn()}
        onEditSlot={handleEditSlot}
        onDeleteSlot={handleDeleteSlot}
        onAddOption={jest.fn()}
        onEditOption={jest.fn()}
        onDeleteOption={jest.fn()}
        onToggleOptionStatus={jest.fn()}
        disabled={false}
      />
    );

    expect(screen.getByRole("heading", { name: "Entrada" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Editar grupo Entrada" }));
    expect(handleEditSlot).toHaveBeenCalledWith(0);

    fireEvent.click(screen.getByRole("button", { name: "Eliminar grupo Entrada" }));
    expect(handleDeleteSlot).toHaveBeenCalledWith(0);
  });

  test("renders move up/down buttons for slots and options with boundary disabled states", () => {
    const handleMoveSlot = jest.fn();
    const handleMoveOption = jest.fn();
    const slots: SlotDraft[] = [
      {
        localId: "slot-1",
        name: "Primero",
        quantity: 1,
        course: "entrada",
        options: [
          { localId: "opt-1", sourceType: "RECIPE", recipeId: "r1", displayName: "Opción A", status: "ACTIVE" },
          { localId: "opt-2", sourceType: "RECIPE", recipeId: "r2", displayName: "Opción B", status: "ACTIVE" },
        ],
      },
      {
        localId: "slot-2",
        name: "Segundo",
        quantity: 1,
        course: "bebida",
        options: [],
      },
    ];

    render(
      <CompositionEditor
        slots={slots}
        onAddSlot={jest.fn()}
        onEditSlot={jest.fn()}
        onDeleteSlot={jest.fn()}
        onMoveSlot={handleMoveSlot}
        onAddOption={jest.fn()}
        onEditOption={jest.fn()}
        onDeleteOption={jest.fn()}
        onToggleOptionStatus={jest.fn()}
        onMoveOption={handleMoveOption}
      />
    );

    expect(screen.getByRole("button", { name: "Subir grupo Primero" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Bajar grupo Segundo" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Bajar grupo Primero" }));
    expect(handleMoveSlot).toHaveBeenCalledWith(0, 1);

    expect(screen.getByRole("button", { name: "Subir opción Opción A" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Bajar opción Opción B" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Subir opción Opción B" }));
    expect(handleMoveOption).toHaveBeenCalledWith(0, 1, 0);
  });
});

