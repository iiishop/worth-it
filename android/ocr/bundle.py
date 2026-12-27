"""Build offline PP-OCRv4 assets. No model or converter is fetched by the app."""

import hashlib
import io
import sys
import tarfile
import tempfile
from pathlib import Path
from urllib.request import urlopen

import numpy as np
import onnx
import paddle2onnx
from onnx import helper, numpy_helper

PADDLE = "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/v2.7.3"
ORT = "https://raw.githubusercontent.com/microsoft/onnxruntime/v1.22.0"
MODELS = {
    "det": (
        "5f7217e0a89612e2f80d62f3c99a8bf5f7ae9cdc1ffd706be7dde07765627edf",
        "8e210ea5b7c34d8ba9ce00bc33ae3c316761c346f4c328f984ace3c7e64653a6",
    ),
    "rec": (
        "830ea228e20c2b30c4db9666066c48512f67a63f5b1a32d0d33dc9170040ce7d",
        "d0b6047ebe2001e4eb137ee71dadcecffaf19bdbd334936a01e6382d4df449f6",
    ),
}
FILES = {
    "keys.txt": (
        PADDLE + "/ppocr/utils/ppocr_keys_v1.txt",
        "28b2362ad4ab2dc38769aa72feb535e3a9ddb3fd2a7585a05920e6393b1dc7f7",
    ),
    "PaddleOCR-LICENSE": (
        PADDLE + "/LICENSE",
        "ff6311c56c1b22c9209c96cc8afc16da91c24ee55a15e14ebc46fe1960dbd856",
    ),
    "ONNXRuntime-LICENSE": (
        ORT + "/LICENSE",
        "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c",
    ),
    "ONNXRuntime-ThirdPartyNotices": (
        ORT + "/ThirdPartyNotices.txt",
        "e9e90971a8e75a9a8ac0c6412e29c1202d079998389915aa485f46c816c3b4cc",
    ),
}


def verify(name, data, digest):
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Unexpected SHA-256 for {name}")
    return data


def fetch(url, digest):
    with urlopen(url, timeout=90) as response:
        return verify(url, response.read(), digest)


# Store large FP32 constants as symmetric per-channel INT8. Expand in the
# graph, so operators and activations retain their original FP32 semantics.
def pack(source, dest):
    model = onnx.load(source)
    g = model.graph
    for i in reversed(range(len(g.node))):
        node = g.node[i]
        if node.op_type != "Constant":
            continue
        tensor = node.attribute[0].t
        if len(tensor.dims) < 2 or len(tensor.raw_data) < 4096 or tensor.data_type != 1:
            continue
        x = numpy_helper.to_array(tensor)
        axis = 1 if x.ndim == 2 else 0
        peak = np.max(
            np.abs(x), axis=tuple(j for j in range(x.ndim) if j != axis), keepdims=True
        )
        scale = np.where(peak == 0, np.float32(1), peak / np.float32(127))
        data = np.rint(x / scale).astype(np.int8)
        y = node.output[0]
        args = [y + "__q", y + "__scale", y + "__zero"]
        for key, val in zip(
            args, (data, scale.flatten(), np.zeros(scale.size, dtype=np.int8))
        ):
            g.initializer.append(numpy_helper.from_array(val, key))
        node.CopyFrom(helper.make_node("DequantizeLinear", args, [y], axis=axis))
    onnx.checker.check_model(model)
    onnx.save(model, dest)


def bundle(output):
    output.mkdir(parents=True, exist_ok=True)
    for name, (url, digest) in FILES.items():
        (output / name).write_bytes(fetch(url, digest))
    for kind, (archive_hash, model_hash) in MODELS.items():
        prefix = f"ch_PP-OCRv4_{kind}_infer"
        url = f"https://paddleocr.bj.bcebos.com/PP-OCRv4/chinese/{prefix}.tar"
        data = fetch(url, archive_hash)
        with (
            tempfile.TemporaryDirectory() as folder,
            tarfile.open(fileobj=io.BytesIO(data)) as archive,
        ):
            root = Path(folder)
            for name in ("inference.pdmodel", "inference.pdiparams"):
                (root / name).write_bytes(
                    archive.extractfile(f"{prefix}/{name}").read()
                )
            graph = root / "model.onnx"
            paddle2onnx.export(
                str(root / "inference.pdmodel"),
                str(root / "inference.pdiparams"),
                str(graph),
                opset_version=14,
            )
            packed = root / "packed.onnx"
            pack(graph, packed)
            (output / f"{kind}.onnx").write_bytes(
                verify(kind, packed.read_bytes(), model_hash)
            )
    (output / "NOTICE").write_text(
        "PaddleOCR ch_PP-OCRv4_det and ch_PP-OCRv4_rec, converted to ONNX with "
        "INT8 weight storage by WorthIt. See PaddleOCR-LICENSE.\n"
        "ONNX Runtime 1.22.0. See ONNXRuntime-LICENSE and ONNXRuntime-ThirdPartyNotices.\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    bundle(Path(sys.argv[1]))
