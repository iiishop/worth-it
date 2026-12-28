"""Convert the PIR recognition graph in its own pinned Paddle 3 environment."""

import io
import sys
import tarfile
import tempfile
from pathlib import Path

import numpy as np
import onnx
import paddle2onnx
import yaml

from onnx import TensorProto, helper, numpy_helper

from bundle import fetch, verify

SOURCE = "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/v3.0.3"
MODEL = "https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-OCRv5_mobile_rec_infer.tar"


def pack_recognizer(source, dest):
    """Store large weight tensors in binary16, retaining FP32 operator inputs."""
    model = onnx.load(source)
    for node in model.graph.node:
        if node.op_type != "Constant":
            continue
        tensor = node.attribute[0].t
        if (
            tensor.data_type != TensorProto.FLOAT
            or len(tensor.dims) < 2
            or len(tensor.raw_data) < 4096
        ):
            continue
        output = node.output[0]
        name = output + "__fp16"
        with np.errstate(over="raise", invalid="raise"):
            weights = numpy_helper.to_array(tensor).astype(np.float16)
        model.graph.initializer.append(numpy_helper.from_array(weights, name))
        node.CopyFrom(helper.make_node("Cast", [name], [output], to=TensorProto.FLOAT))
    onnx.checker.check_model(model)
    onnx.save(model, dest)


def bundle_recognizer(output):
    keys = fetch(
        SOURCE + "/ppocr/utils/dict/ppocrv5_dict.txt",
        "d1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b",
    )
    license_text = fetch(
        SOURCE + "/LICENSE",
        "3840c5c0c61c294264d2dd77b8777be6ddd90121ef4e0e64abcd22edea581d6e",
    )
    data = fetch(MODEL, "566b9512b34e34a9f0db54d87b51fa5a0b9ed2cf1ab7e49728cc0b8b5a64f414")
    with tempfile.TemporaryDirectory() as folder, tarfile.open(fileobj=io.BytesIO(data)) as tar:
        root = Path(folder)
        for name in ("inference.json", "inference.pdiparams", "inference.yml"):
            (root / name).write_bytes(tar.extractfile("PP-OCRv5_mobile_rec_infer/" + name).read())
        config = yaml.safe_load((root / "inference.yml").read_bytes())
        alphabet = keys.decode("utf-8").rstrip("\n").split("\n")
        if config["PostProcess"]["character_dict"] != alphabet:
            raise ValueError("Recognition alphabet and model differ")
        graph = root / "raw.onnx"
        # Avoid Polygraphy's automatic dependency installation during export.
        paddle2onnx.export(
            str(root / "inference.json"),
            str(root / "inference.pdiparams"),
            str(graph),
            opset_version=14,
            optimize_tool=None,
        )
        shape = onnx.load(graph).graph.output[0].type.tensor_type.shape.dim
        if shape[-1].dim_value != len(alphabet) + 2:
            raise ValueError("CTC output must include blank and space")
        packed = root / "rec.onnx"
        pack_recognizer(graph, packed)
        model = verify("rec", packed.read_bytes(),
                       "2aa792e3574a88841fe2c088ace790baa574292dd8a3c4e162da8ffa84bd0523")
    output.mkdir(parents=True, exist_ok=True)
    (output / "rec.onnx").write_bytes(model)
    (output / "keys.txt").write_bytes(keys)
    (output / "PaddleOCR-v5-LICENSE").write_bytes(license_text)


if __name__ == "__main__":
    bundle_recognizer(Path(sys.argv[1]))
