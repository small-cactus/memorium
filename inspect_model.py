
import coremltools as ct
import os

image_model_path = "models/mobileclip-s0/mobileclip_s0_image.mlpackage"
text_model_path = "models/mobileclip-s0/mobileclip_s0_text.mlpackage"

print("--- Image Model ---")
if os.path.exists(image_model_path):
    img_model = ct.models.MLModel(image_model_path)
    print(img_model.input_description)
    for i in img_model._spec.description.input:
        print(f"Name: {i.name}, Type: {i.type.WhichOneof('Type')}")
        if i.type.HasField('imageType'):
            print(f"  Width: {i.type.imageType.width}, Height: {i.type.imageType.height}")
else:
    print(f"File not found: {image_model_path}")

print("\n--- Text Model ---")
if os.path.exists(text_model_path):
    txt_model = ct.models.MLModel(text_model_path)
    print(txt_model.input_description)
    for i in txt_model._spec.description.input:
        print(f"Name: {i.name}, Type: {i.type.WhichOneof('Type')}")
else:
    print(f"File not found: {text_model_path}")
